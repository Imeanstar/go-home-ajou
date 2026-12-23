import { waitUntil } from '@vercel/functions';
import { randomUUID } from 'node:crypto';
import { query, tx, moveOld } from './db.js';
import { Fail, HOUR, KEEP, json, limit, readBody, sha, text } from './util.js';
import { admin } from './admin.js';
import { old } from './old.js';

// 퀴즈 정답. 문제와 보기는 public/index.html의 QUIZ
const ANSWER = { student: '종합관', alumni: '김상배' };
const OPEN_TTL = 6 * HOUR; // 출발 안 하면 6시간 뒤 내림
const MAX_MSG = 500;
const GONE = '없어졌거나 끝난 방입니다.';

function check(body, role) {
  const kinds = role === 'student' ? ['student'] : ['student', 'alumni'];
  if (!kinds.includes(body.who) || body.answer !== ANSWER[body.who]) throw new Fail(403, '퀴즈 정답이 아닙니다. 다시 고르세요.');
  // 거리는 휴대폰에서 계산. 좌표는 서버로 안 보냄
  if (body.who === 'student' && body.near !== true) throw new Fail(400, '재학생은 학교 근처에서만 쓸 수 있습니다. 위치를 확인하세요.');
}

const hashOf = (req) => sha((req.headers.get('authorization') || '').replace(/^Bearer /, '') || randomUUID());

async function list() {
  const now = Date.now();
  waitUntil(maybePurge(now));
  const r = await query(`SELECT
    (SELECT COALESCE(json_agg(o), '[]') FROM (SELECT r.id, from_area AS "from", to_area AS "to", fare, note, seats,
        depart_at AS "departAt", created_at AS at, m.riders, m.senior, m.host
      FROM rooms r JOIN LATERAL (SELECT COUNT(*) FILTER (WHERE role='student') AS riders, COALESCE(bool_or(role='senior'), false) AS senior,
        (array_agg(nick ORDER BY id) FILTER (WHERE role='student'))[1] AS host FROM members WHERE room_id=r.id) m ON true
      WHERE status='open' AND expires_at>$1 ORDER BY COALESCE(depart_at, created_at), created_at LIMIT 200) o) AS open,
    (SELECT COALESCE(json_agg(d), '[]') FROM (SELECT id, from_area AS "from", to_area AS "to", closed_at AS at, status='done' AS done
      FROM rooms WHERE status<>'open' AND closed_at>$2 AND from_area IS NOT NULL ORDER BY closed_at DESC LIMIT 30) d) AS gone,
    json_build_object(
      'waiting', (SELECT COUNT(*) FROM members m JOIN rooms r ON r.id=m.room_id WHERE r.status='open' AND r.expires_at>$1 AND m.role='student'),
      'open', (SELECT COUNT(*) FROM rooms WHERE status='open' AND expires_at>$1),
      'gone', (SELECT COUNT(*) FROM rooms WHERE status<>'open'),
      'seniors', (SELECT COUNT(gave) FROM rooms), 'gave', (SELECT COALESCE(SUM(gave), 0) FROM rooms)) AS counts`, [now, now - KEEP]);
  return json(r.rows[0]);
}

// 참가자가 보는 방. after 뒤의 메시지만 보냄
async function view(id, hash, after = 0) {
  const now = Date.now();
  const r = (await query(`SELECT r.id, r.status, from_area AS "from", to_area AS "to", fare, note, seats, depart_at AS "departAt",
      created_at AS at, me.id AS me, me.role,
      (SELECT json_agg(json_build_object('id', id, 'nick', nick, 'role', role) ORDER BY id) FROM members WHERE room_id=r.id) AS members,
      (SELECT COALESCE(json_agg(json_build_object('id', id, 'by', member_id, 'role', role, 'nick', nick, 'body', body, 'at', at) ORDER BY id), '[]')
        FROM msgs WHERE room_id=r.id AND id>$3) AS msgs
    FROM rooms r JOIN members me ON me.room_id=r.id AND me.hash=$2
    WHERE r.id=$1 AND ((status='open' AND expires_at>$4) OR (status<>'open' AND closed_at>$5))`,
    [id, hash, after, now, now - KEEP])).rows[0];
  if (!r) throw new Fail(404, GONE);
  r.host = r.members.find((m) => m.role === 'student')?.id === r.me;
  return r;
}

const sys = (q, id, body) => q(`INSERT INTO msgs (room_id, role, body, at) VALUES ($1,'sys',$2,$3)`, [id, body, Date.now()]);

// 방 행을 잠그고 작업. 정원, 선배 한 명 규칙이 동시 요청에도 지켜짐
const inRoom = (id, hash, fn) => tx(async (q) => {
  const now = Date.now();
  const room = (await q(`SELECT * FROM rooms WHERE id=$1 AND ((status='open' AND expires_at>$2) OR (status='called' AND closed_at>$3)) FOR UPDATE`,
    [id, now, now - KEEP])).rows[0];
  const all = room ? (await q('SELECT * FROM members WHERE room_id=$1 ORDER BY id', [id])).rows : [];
  const me = all.find((m) => m.hash === hash);
  if (!room || (hash && !me)) throw new Fail(404, GONE);
  const students = all.filter((m) => m.role === 'student'), senior = all.find((m) => m.role === 'senior');
  return fn(q, { room, me, students, senior, host: !!me && students[0]?.id === me.id });
});

const addMember = async (q, id, role, nick, hash) =>
  q('INSERT INTO members (room_id, role, nick, hash, at) VALUES ($1,$2,$3,$4,$5)', [id, role, nick, hash, Date.now()]);

async function create(ip, body) {
  check(body, 'student');
  const nick = text(body.nick, '닉네임', 12);
  const from = text(body.from, '출발 위치', 30);
  const to = text(body.to, '도착 동네', 30);
  const note = text(body.note, '메모', 80, false);
  const fare = Number(body.fare), seats = Number(body.seats), wait = Number(body.wait);
  if (!Number.isInteger(fare) || fare < 1000 || fare > 200000)
    throw new Fail(400, '예상 요금은 1,000원에서 200,000원 사이로 입력하세요.');
  if (![1, 2, 3].includes(seats)) throw new Fail(400, '인원은 1명에서 3명까지 고를 수 있습니다.');
  if (!Number.isInteger(wait) || wait < 0 || wait > 180) throw new Fail(400, '출발 시각을 고르세요.');
  await limit('new:' + ip, 10, '짧은 시간에 방을 너무 많이 만들었습니다. 1분 뒤에 다시 시도하세요.');
  const id = randomUUID(), token = randomUUID(), now = Date.now();
  await tx(async (q) => {
    await q(`INSERT INTO rooms (id, from_area, to_area, fare, note, seats, depart_at, created_at, expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, from, to, fare, note, seats, now + wait * 60e3, now, now + OPEN_TTL]);
    await addMember(q, id, 'student', nick, sha(token));
    await sys(q, id, `${nick}님이 방을 만들었습니다.`);
  });
  return json({ id, token, room: await view(id, sha(token)) }, 201);
}

async function join(ip, id, body) {
  const role = body.role;
  if (!['student', 'senior'].includes(role)) throw new Fail(400, '요청 형식이 잘못되었습니다.');
  check(body, role);
  const nick = text(body.nick, '닉네임', 12), token = randomUUID();
  // 방 쓸어담기 방지
  await limit('join:' + ip, 10, '짧은 시간에 방에 너무 많이 들어갔습니다. 1분 뒤에 다시 시도하세요.');
  await inRoom(id, null, async (q, { room, students, senior }) => {
    if (room.status !== 'open') throw new Fail(409, '이미 출발한 방입니다.');
    if (role === 'student' && students.length >= room.seats) throw new Fail(409, '자리가 다 찼습니다.');
    if (role === 'senior' && senior) throw new Fail(409, '다른 선배가 먼저 들어갔습니다.');
    if ([...students, senior].some((m) => m?.nick === nick)) throw new Fail(400, '방에 같은 닉네임이 있습니다. 다른 닉네임을 쓰세요.');
    await addMember(q, id, role, nick, sha(token));
    await sys(q, id, `${nick}${role === 'senior' ? ' 선배가' : '님이'} 들어왔습니다.`);
  });
  return json({ id, token, room: await view(id, sha(token)) }, 201);
}

async function say(id, hash, body) {
  const msg = text(body.body, '메시지', 300);
  return json(await inRoom(id, hash, async (q, { me }) => {
    const c = (await q('SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE member_id=$2 AND at>$3) AS mine FROM msgs WHERE room_id=$1',
      [id, me.id, Date.now() - 60e3])).rows[0];
    if (c.n >= MAX_MSG || c.mine >= 40) throw new Fail(409, '메시지가 너무 많습니다. 잠시 뒤에 다시 시도하세요.');
    return (await q(`INSERT INTO msgs (room_id, member_id, role, nick, body, at) VALUES ($1,$2,$3,$4,$5,$6)
      RETURNING id, member_id AS by, role, nick, body, at`, [id, me.id, me.role, me.nick, msg, Date.now()])).rows[0];
  }), 201);
}

// 선배: 택시 불렀어요 / 방장: 우리끼리 출발. 이때부터 못 들어옴
async function call(id, hash) {
  await inRoom(id, hash, async (q, { room, me, senior, host }) => {
    if (room.status !== 'open') throw new Fail(409, '이미 출발한 방입니다.');
    if (me.role === 'student' && senior) throw new Fail(403, '선배가 택시를 부르면 출발합니다.');
    if (me.role === 'student' && !host) throw new Fail(403, '방장만 누를 수 있습니다.');
    await q(`UPDATE rooms SET status='called', closed_at=$2 WHERE id=$1`, [id, Date.now()]);
    await sys(q, id, me.role === 'senior' ? `${me.nick} 선배가 택시를 불렀습니다. 이제 더 들어올 수 없습니다.` : '선배 없이 출발합니다. 이제 더 들어올 수 없습니다.');
  });
  return json({ ok: true });
}

async function wipe(q, id) {
  for (const t of ['rooms WHERE id', 'members WHERE room_id', 'msgs WHERE room_id']) await q(`DELETE FROM ${t}=$1`, [id]);
}

// 나가기, 집에 도착. 마지막 학생이면 방 정리
export async function leave(id, hash, home) {
  await inRoom(id, hash, async (q, { room, me, students, senior, host }) => {
    if (home && (me.role !== 'student' || (room.status === 'open' && !senior))) throw new Fail(409, '출발한 뒤에 누를 수 있습니다.');
    await q('DELETE FROM members WHERE id=$1', [me.id]);
    if (me.role === 'student' && students.length === 1) {
      if (!home && room.status === 'open') return wipe(q, id);
      // 기록은 동네 이름과 후원 금액만 남김. 선배는 도착 화면을 봄
      await q(`UPDATE rooms SET status='done', gave=CASE WHEN $3 THEN fare END, fare=NULL, note=NULL, closed_at=COALESCE(closed_at, $2) WHERE id=$1`,
        [id, Date.now(), !!(home && senior)]);
      return q('DELETE FROM msgs WHERE room_id=$1', [id]);
    }
    await sys(q, id, `${me.nick}${me.role === 'senior' ? ' 선배가' : '님이'} ${home ? '집에 도착했습니다.' : '나갔습니다.'}`);
    if (host) await sys(q, id, `이제 ${students[1].nick}님이 방장입니다.`);
  });
  return json({ ok: true });
}

async function report(ip, id, req, body) {
  const reason = text(body.reason, '신고 이유', 30), more = text(body.more, '설명', 200, false);
  await limit('report:' + ip, 5);
  const ok = await tx(async (q) => {
    const r = (await q(`SELECT r.from_area AS "from", r.to_area AS "to", r.fare, r.note, r.status,
        (SELECT json_agg(json_build_object('nick', nick, 'role', role) ORDER BY id) FROM members WHERE room_id=r.id) AS members,
        (SELECT json_agg(x) FROM (SELECT role, nick, body, at FROM msgs WHERE room_id=r.id ORDER BY id DESC LIMIT 100) x) AS msgs,
        (SELECT nick FROM members WHERE room_id=r.id AND hash=$2) AS reporter
      FROM rooms r WHERE id=$1 AND from_area IS NOT NULL`, [id, hashOf(req)])).rows[0];
    if (!r) return false;
    const { reporter, ...snap } = r;
    snap.msgs?.reverse();
    await q('INSERT INTO reports (room_id, reporter, reason, snap, at) VALUES ($1,$2,$3,$4,$5)',
      [id, reporter, more ? `${reason}: ${more}` : reason, JSON.stringify(snap), Date.now()]);
    return true;
  });
  if (!ok) throw new Fail(404, GONE);
  return json({ ok: true }, 201);
}

const purge = (now) => tx(async (q) => {
  await moveOld(q);
  await q(`DELETE FROM rooms WHERE status='open' AND expires_at<=$1`, [now]);
  // 행은 남김. 누적 수 세는 용도
  await q(`UPDATE rooms SET status='done', from_area=NULL, to_area=NULL, fare=NULL, note=NULL
    WHERE status<>'open' AND closed_at<=$1 AND from_area IS NOT NULL`, [now - KEEP]);
  for (const t of ['members', 'msgs'])
    await q(`DELETE FROM ${t} WHERE room_id NOT IN (SELECT id FROM rooms WHERE status='open' OR closed_at>$1)`, [now - KEEP]);
  await q('DELETE FROM reports WHERE at<=$1', [now - 7 * KEEP]);
  await q('DELETE FROM limits WHERE win<$1', [Math.floor(now / 60e3) - 1]);
});

// 무료 요금제 크론은 하루 한 번뿐이라 목록 볼 때도 정리
let purgedAt = 0;
async function maybePurge(now) {
  if (now - purgedAt < 600e3) return;
  purgedAt = now;
  await purge(now).catch((e) => console.error('purge', e));
}

// 속도 점검용. DB 지역과 왕복 시간
async function health() {
  await query('SELECT 1');
  const t = performance.now();
  await query('SELECT 1');
  const ms = Math.round(performance.now() - t);
  const host = new URL(process.env.DATABASE_URL || process.env.POSTGRES_URL).hostname;
  return json({ server: process.env.VERCEL_REGION || 'local', db: host.match(/\b[a-z]{2}-[a-z]+-\d\b/)?.[0] || null, dbMs: ms });
}

async function route(req) {
  const url = new URL(req.url);
  const parts = url.pathname.split('/').filter(Boolean); // api, rooms, id, action
  const [, res, id, action] = parts;
  const m = req.method, get = m === 'GET', post = m === 'POST';
  const ip = sha('ip:' + (req.headers.get('x-real-ip') || 'local')).slice(0, 32); // IP 원본은 저장 안 함
  if (get && res === 'purge' && !id) { await maybePurge(Date.now()); return json({ ok: true }); }
  if (get && res === 'health' && !id) return health();
  if (res === 'admin') return admin(req, ip, id, action);
  if (res === 'requests') return old(req, id, action, hashOf(req), { say, leave });
  if (res === 'rooms' && parts.length <= 4) {
    if (get && !id) return list();
    if (get && !action) return json(await view(id, hashOf(req), Number(url.searchParams.get('after')) || 0));
    if (post && !id) return create(ip, await readBody(req));
    if (post && action === 'join') return join(ip, id, await readBody(req));
    if (post && action === 'messages') return say(id, hashOf(req), await readBody(req));
    if (post && action === 'call') return call(id, hashOf(req));
    if (post && action === 'leave') return leave(id, hashOf(req), false);
    if (post && action === 'home') return leave(id, hashOf(req), true);
    if (post && action === 'report') return report(ip, id, req, await readBody(req));
  }
  throw new Fail(404, '없는 주소입니다.');
}

export async function handle(req) {
  try {
    return await route(req);
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: '서버 오류입니다. 잠시 뒤에 다시 시도하세요.' }, 500);
  }
}
