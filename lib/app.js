import { waitUntil } from '@vercel/functions';
import { query, tx } from './db.js';

// 퀴즈 정답. 문제와 보기는 public/index.html의 QUIZ
const ANSWER = { student: '종합관', alumni: '김상배' };
const HOUR = 3600e3;
const OPEN_TTL = 6 * HOUR;    // 매칭 안 되면 6시간 뒤 내림
const KEEP = 24 * HOUR;       // 매칭 정보 보관 시간
const MAX_MSG = 300;          // 방 하나에 쌓을 메시지 수

class Fail extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}

const json = (data, status = 200) =>
  Response.json(data, { status, headers: { 'cache-control': 'no-store' } });

const sha = async (s) => {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
};

function text(v, name, max, required = true) {
  const s = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
  if (required && !s) throw new Fail(400, `${name}을(를) 입력하세요.`);
  if (s.length > max) throw new Fail(400, `${name}은(는) ${max}자까지 쓸 수 있습니다.`);
  return s;
}

async function sameCode(input, secret) {
  // 코드 설정 안 했으면 무조건 거절
  if (!secret || typeof input !== 'string') return false;
  return (await sha(input.trim())) === (await sha(secret));
}

function needQuiz(body, ...kinds) {
  if (!kinds.includes(body.who) || body.answer !== ANSWER[body.who]) throw new Fail(403, '퀴즈 정답이 아닙니다. 다시 고르세요.');
}

async function readBody(req) {
  const raw = await req.text();
  if (raw.length > 5000) throw new Fail(413, '내용이 너무 깁니다.');
  try {
    const b = JSON.parse(raw);
    if (b && typeof b === 'object') return b;
  } catch {}
  throw new Fail(400, '요청 형식이 잘못되었습니다.');
}

// DB 왕복이 느려서 자주 쓰는 건 전부 쿼리 하나로 처리
async function list() {
  const now = Date.now();
  waitUntil(maybePurge(now));
  // 완료 목록엔 닉네임도 안 내보냄
  const r = await query(`SELECT
    (SELECT COALESCE(json_agg(o), '[]') FROM (SELECT id, nick, from_area AS "from", to_area AS "to", fare, note, created_at AS at
      FROM requests WHERE status='open' AND expires_at>$1 ORDER BY created_at LIMIT 200) o) AS open,
    (SELECT COALESCE(json_agg(m), '[]') FROM (SELECT id, from_area AS "from", to_area AS "to", matched_at AS at, status='done' AS done
      FROM requests WHERE status IN ('matched','done') AND matched_at>$2 ORDER BY matched_at DESC LIMIT 30) m) AS matched,
    (SELECT json_build_object('open', COUNT(*) FILTER (WHERE status='open' AND expires_at>$1),
      'matched', COUNT(*) FILTER (WHERE status IN ('matched','done'))) FROM requests) AS counts`, [now, now - KEEP]);
  return json(r.rows[0]);
}

// 1분 단위 횟수 제한. 다른 쿼리 앞에 붙여 씀
const LIMIT = (key, win) => `lim AS (INSERT INTO limits (key, win, n) VALUES (${key},${win},1) ON CONFLICT (key) DO UPDATE
  SET n = CASE WHEN limits.win=EXCLUDED.win THEN limits.n+1 ELSE 1 END, win=EXCLUDED.win RETURNING n)`;
const minute = () => Math.floor(Date.now() / 60e3);

async function create(ip, body) {
  needQuiz(body, 'student');
  const nick = text(body.nick, '닉네임', 12);
  const from = text(body.from, '출발 위치', 30);
  const to = text(body.to, '도착 동네', 30);
  const note = text(body.note, '메모', 80, false);
  const fare = Number(body.fare);
  if (!Number.isInteger(fare) || fare < 1000 || fare > 100000)
    throw new Fail(400, '예상 요금은 1,000원에서 100,000원 사이로 입력하세요.');
  const id = crypto.randomUUID(), token = crypto.randomUUID(), now = Date.now();
  const r = await query(`WITH ${LIMIT('$1', '$2')}
    INSERT INTO requests (id, nick, from_area, to_area, fare, note, junior_hash, created_at, expires_at)
    SELECT $3,$4,$5,$6,$7::int,$8,$9,$10::bigint,$11::bigint FROM lim WHERE n<=10`,
    ['new:' + ip, minute(), id, nick, from, to, fare, note, await sha(token), now, now + OPEN_TTL]);
  if (!r.rowCount) throw new Fail(429, '짧은 시간에 방을 너무 많이 만들었습니다. 1분 뒤에 다시 시도하세요.');
  return json({ id, token, room: { id, role: 'junior', status: 'open', nick, from, to, fare, note, at: now, senior: null, msgs: [] } }, 201);
}

async function join(ip, id, body) {
  needQuiz(body, 'student', 'alumni');
  const nick = text(body.nick, '닉네임', 12);
  const token = crypto.randomUUID(), now = Date.now();
  // status 조건 덕분에 동시에 눌러도 한 명만 성공. 분당 횟수 제한은 방 쓸어담기 방지
  const r = (await query(`WITH ${LIMIT('$1', '$2')},
    up AS (UPDATE requests SET status='matched', senior_nick=$3, senior_hash=$4, matched_at=$5
      WHERE id=$6 AND status='open' AND expires_at>$5 AND (SELECT n FROM lim)<=5 RETURNING *)
    SELECT (SELECT n FROM lim) AS n, up.* FROM (SELECT 1) one LEFT JOIN up ON true`,
    ['join:' + ip, minute(), nick, await sha(token), now, id])).rows[0];
  if (r.n > 5) throw new Fail(429, '짧은 시간에 방에 너무 많이 들어갔습니다. 1분 뒤에 다시 시도하세요.');
  if (!r.id) throw new Fail(409, '다른 선배가 먼저 들어갔거나 취소된 방입니다.');
  return json({ id, token, room: view(r, 'senior', []) }, 201);
}

const view = (r, role, msgs) => ({
  id: r.id, role, status: r.status, nick: r.nick, from: r.from_area, to: r.to_area, fare: r.fare, note: r.note,
  at: r.created_at, senior: r.senior_nick, msgs,
});

const tokenHash = async (req) => sha((req.headers.get('authorization') || '').replace(/^Bearer /, '') || crypto.randomUUID());

// 방과 대화를 같이 읽음. 당사자가 아니면 404
async function owned(id, req) {
  const h = await tokenHash(req), now = Date.now();
  const row = (await query(`SELECT r.*, (SELECT COALESCE(json_agg(m ORDER BY m.id), '[]')
      FROM (SELECT id, role, body, at FROM messages WHERE request_id=r.id AND r.status='matched') m) AS msgs
    FROM requests r WHERE id=$1 AND $2 IN (junior_hash, senior_hash)
      AND ((status='open' AND expires_at>$3) OR (status IN ('matched','done') AND matched_at>$4))`, [id, h, now, now - KEEP])).rows[0];
  if (!row) throw new Fail(404, '취소되었거나 끝난 신청입니다.');
  return { row, role: h === row.junior_hash ? 'junior' : 'senior', h };
}

async function detail(id, req) {
  const { row, role } = await owned(id, req);
  return json(view(row, role, row.msgs));
}

async function say(id, req, body) {
  const msg = text(body.body, '메시지', 300), now = Date.now();
  // 방 행을 잠가서, 선배가 나간 뒤 이전 메시지가 새 방에 섞이지 않게 함. 분당 60개 제한
  const r = await query(`WITH room AS MATERIALIZED (SELECT id, CASE WHEN junior_hash=$2 THEN 'junior' ELSE 'senior' END AS role
      FROM requests WHERE id=$1 AND status='matched' AND matched_at>$5 AND $2 IN (junior_hash, senior_hash) FOR UPDATE)
    INSERT INTO messages (request_id, role, body, at) SELECT id, role, $3, $4::bigint FROM room
    WHERE (SELECT COUNT(*) FROM messages WHERE request_id=$1) < ${MAX_MSG}
      AND (SELECT COUNT(*) FROM messages WHERE request_id=$1 AND at>$4::bigint-60000) < 60
    RETURNING id, role, body, at`, [id, await tokenHash(req), msg, now, now - KEEP]);
  if (r.rowCount) return json(r.rows[0], 201);
  await owned(id, req); // 권한 없으면 여기서 404
  throw new Fail(409, '지금은 메시지를 보낼 수 없습니다. 잠시 뒤에 다시 시도하세요.');
}

async function release(id, req) {
  const { role, h } = await owned(id, req);
  await tx(async (q) => {
    const r = await q(`UPDATE requests SET status='open', senior_nick=NULL, senior_hash=NULL, matched_at=NULL,
      expires_at=$1 WHERE id=$2 AND status='matched' AND ${role}_hash=$3`, [Date.now() + OPEN_TTL, id, h]);
    if (!r.rowCount) throw new Fail(409, '매칭 상태가 아닙니다.');
    await q('DELETE FROM messages WHERE request_id=$1', [id]); // 다음 선배가 못 보게
  });
  return json({ ok: true });
}

// 후배가 도착하면 방 정리. 선배에게는 도착 사실만 남김
async function done(id, req) {
  const h = await tokenHash(req);
  await tx(async (q) => {
    const r = await q(`UPDATE requests SET status='done', nick=NULL, fare=NULL, note=NULL, junior_hash=NULL, senior_nick=NULL
      WHERE id=$1 AND status='matched' AND junior_hash=$2`, [id, h]);
    if (!r.rowCount) throw new Fail(404, '취소되었거나 끝난 신청입니다.');
    await q('DELETE FROM messages WHERE request_id=$1', [id]);
  });
  return json({ ok: true });
}

async function needAdmin(req, ip) {
  await limit('admin:' + ip, 20); // 코드 찍어보기 방지
  let code = '';
  try { code = decodeURI(req.headers.get('x-admin-code') || ''); } catch {} // 한글 코드 대비
  if (!(await sameCode(code, process.env.ADMIN_CODE))) throw new Fail(403, '운영자 코드가 맞지 않습니다.');
}

async function remove(id, req, ip) {
  if (req.headers.has('x-admin-code')) {
    await needAdmin(req, ip);
  } else {
    const { role } = await owned(id, req);
    if (role !== 'junior') throw new Fail(403, '신청한 후배만 취소할 수 있습니다.');
  }
  await tx(async (q) => {
    await q('DELETE FROM requests WHERE id=$1', [id]);
    await q('DELETE FROM messages WHERE request_id=$1', [id]);
  });
  return json({ ok: true });
}

async function purge(now) {
  await tx(async (q) => {
    await q(`DELETE FROM requests WHERE status='open' AND expires_at<=$1`, [now]);
    // 행은 남김. 누적 매칭 수 세는 용도
    await q(`UPDATE requests SET nick=NULL, from_area=NULL, to_area=NULL, fare=NULL, note=NULL,
      junior_hash=NULL, senior_nick=NULL, senior_hash=NULL
      WHERE status IN ('matched','done') AND matched_at<=$1 AND from_area IS NOT NULL`, [now - KEEP]);
    await q(`DELETE FROM messages WHERE request_id NOT IN
      (SELECT id FROM requests WHERE status='matched' AND matched_at>$1)`, [now - KEEP]);
    await q('DELETE FROM limits WHERE win<$1', [Math.floor(now / 60e3) - 1]);
  });
}

// 무료 요금제 크론은 하루 한 번뿐이라 목록 볼 때도 정리
let purgedAt = 0;
async function maybePurge(now) {
  if (now - purgedAt < 600e3) return;
  purgedAt = now;
  await purge(now).catch((e) => console.error('purge', e));
}

async function limit(key, max) {
  const r = await query(`WITH ${LIMIT('$1', '$2')} SELECT n FROM lim`, [key, minute()]);
  if (r.rows[0].n > max) throw new Fail(429, '요청이 너무 많습니다. 1분 뒤에 다시 시도하세요.');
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
  const parts = new URL(req.url).pathname.split('/').filter(Boolean); // api, requests, id, action
  const [, res, id, action] = parts;
  const m = req.method;
  if (m === 'GET' && res === 'purge' && !id) { await maybePurge(Date.now()); return json({ ok: true }); }
  if (m === 'GET' && res === 'health' && !id) return health();
  const ip = (await sha('ip:' + (req.headers.get('x-real-ip') || 'local'))).slice(0, 32); // IP 원본은 저장 안 함
  if (m === 'POST' && res === 'admin' && !id) { await needAdmin(req, ip); return json({ ok: true }); }
  if (res !== 'requests' || parts.length > 4) throw new Fail(404, '없는 주소입니다.');
  if (m === 'GET' && !id) return list();
  if (m === 'GET' && !action) return detail(id, req);

  if (m === 'POST' && !id) return create(ip, await readBody(req));
  if (m === 'POST' && action === 'join') return join(ip, id, await readBody(req));
  if (m === 'POST' && action === 'messages') return say(id, req, await readBody(req));
  await limit('ip:' + ip, 60);
  if (m === 'POST' && action === 'release') return release(id, req);
  if (m === 'POST' && action === 'done') return done(id, req);
  if (m === 'DELETE' && id && !action) return remove(id, req, ip);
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
