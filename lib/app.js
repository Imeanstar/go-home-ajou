import { verify } from './google.js';
import { query, tx } from './db.js';

const DOMAIN = 'ajou.ac.kr';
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

async function needAjou(body) {
  const env = process.env;
  // TEST_JWKS는 로컬 테스트에서만 인정
  const testKeys = !env.VERCEL && env.TEST_JWKS ? JSON.parse(env.TEST_JWKS) : null;
  const u = await verify(body.credential, env.GOOGLE_CLIENT_ID, DOMAIN, testKeys);
  if (!u) throw new Fail(401, '로그인이 만료되었습니다. 다시 로그인하세요.');
  if (!u.ok) throw new Fail(403, `아주대 구글 계정(@${DOMAIN})으로 로그인하세요.`);
  return sha('google:' + u.sub);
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

async function list() {
  const now = Date.now();
  await maybePurge(now);
  const [open, matched, count] = await Promise.all([
    query(`SELECT id, nick, from_area AS "from", to_area AS "to", fare, note, created_at AS at
      FROM requests WHERE status='open' AND expires_at>$1 ORDER BY created_at LIMIT 200`, [now]),
    // 완료 목록엔 닉네임도 안 내보냄
    query(`SELECT id, from_area AS "from", to_area AS "to", matched_at AS at
      FROM requests WHERE status='matched' AND matched_at>$1 ORDER BY matched_at DESC LIMIT 30`, [now - KEEP]),
    query(`SELECT COUNT(*) FILTER (WHERE status='open' AND expires_at>$1) AS open,
      COUNT(*) FILTER (WHERE status='matched') AS matched FROM requests`, [now]),
  ]);
  return json({ open: open.rows, matched: matched.rows, counts: count.rows[0] });
}

async function create(body) {
  const user = await needAjou(body);
  const nick = text(body.nick, '닉네임', 12);
  const from = text(body.from, '출발 위치', 30);
  const to = text(body.to, '도착 동네', 30);
  const note = text(body.note, '메모', 80, false);
  const fare = Number(body.fare);
  if (!Number.isInteger(fare) || fare < 1000 || fare > 100000)
    throw new Fail(400, '예상 요금은 1,000원에서 100,000원 사이로 입력하세요.');
  const id = crypto.randomUUID(), token = crypto.randomUUID(), now = Date.now();
  const hash = await sha(token);
  // 한 사람당 기다리는 방은 하나. 새로 만들면 이전 방은 지움
  await tx(async (q) => {
    await q('SELECT pg_advisory_xact_lock(hashtext($1))', [user]);
    await q(`DELETE FROM requests WHERE status='open' AND user_hash=$1`, [user]);
    await q(`INSERT INTO requests
      (id, nick, from_area, to_area, fare, note, junior_hash, user_hash, created_at, expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [id, nick, from, to, fare, note, hash, user, now, now + OPEN_TTL]);
  });
  return json({ id, token }, 201);
}

async function join(id, body) {
  const nick = text(body.nick, '닉네임', 12);
  const token = crypto.randomUUID(), now = Date.now();
  // status 조건 덕분에 동시에 눌러도 한 명만 성공
  const r = await query(`UPDATE requests SET status='matched', senior_nick=$1, senior_hash=$2, matched_at=$3
    WHERE id=$4 AND status='open' AND expires_at>$3`, [nick, await sha(token), now, id]);
  if (!r.rowCount) throw new Fail(409, '다른 선배가 먼저 들어갔거나 취소된 방입니다.');
  return json({ id, token }, 201);
}

async function owned(id, req) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer /, '');
  const row = token && (await query('SELECT * FROM requests WHERE id=$1', [id])).rows[0];
  const gone = new Fail(404, '취소되었거나 끝난 신청입니다.');
  if (!row) throw gone;
  if (row.status === 'open' && row.expires_at <= Date.now()) throw gone;
  if (row.status === 'matched' && row.matched_at <= Date.now() - KEEP) throw gone;
  const h = await sha(token);
  if (h === row.junior_hash) return { row, role: 'junior', h };
  if (h === row.senior_hash) return { row, role: 'senior', h };
  throw gone;
}

async function detail(id, req) {
  const { row: r, role, h } = await owned(id, req);
  // 읽는 사이 선배가 바뀔 수 있어서 권한을 같이 확인
  const msgs = r.status === 'matched'
    ? (await query(`SELECT m.id, m.role, m.body, m.at FROM messages m JOIN requests r ON r.id=m.request_id
        WHERE r.id=$1 AND r.${role}_hash=$2 ORDER BY m.id`, [id, h])).rows
    : [];
  return json({
    id, role, status: r.status, nick: r.nick, from: r.from_area, to: r.to_area, fare: r.fare, note: r.note,
    at: r.created_at, senior: r.senior_nick, msgs,
  });
}

async function say(id, req, body) {
  const { role, h } = await owned(id, req);
  const msg = text(body.body, '메시지', 300);
  // 방 행을 잠가서, 선배가 나간 뒤 이전 메시지가 새 방에 섞이지 않게 함
  await tx(async (q) => {
    const room = await q(`SELECT 1 FROM requests WHERE id=$1 AND status='matched' AND ${role}_hash=$2 FOR UPDATE`, [id, h]);
    const { n } = (await q('SELECT COUNT(*) AS n FROM messages WHERE request_id=$1', [id])).rows[0];
    if (!room.rowCount || n >= MAX_MSG) throw new Fail(409, '지금은 메시지를 보낼 수 없습니다.');
    await q('INSERT INTO messages (request_id, role, body, at) VALUES ($1,$2,$3,$4)', [id, role, msg, Date.now()]);
  });
  return json({ ok: true }, 201);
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

async function remove(id, req) {
  const admin = req.headers.get('x-admin-code');
  if (admin) {
    let code = '';
    try { code = decodeURI(admin); } catch {} // 한글 코드 대비
    if (!(await sameCode(code, process.env.ADMIN_CODE))) throw new Fail(403, '운영자 코드가 맞지 않습니다.');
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
      junior_hash=NULL, user_hash=NULL, senior_nick=NULL, senior_hash=NULL
      WHERE status='matched' AND matched_at<=$1 AND junior_hash IS NOT NULL`, [now - KEEP]);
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

async function limit(key, max, msg) {
  const win = Math.floor(Date.now() / 60e3);
  const r = await query(`INSERT INTO limits (key, win, n) VALUES ($1,$2,1) ON CONFLICT (key) DO UPDATE
    SET n = CASE WHEN limits.win=$2 THEN limits.n+1 ELSE 1 END, win=$2 RETURNING n`, [key, win]);
  if (r.rows[0].n > max) throw new Fail(429, msg);
}

async function route(req) {
  const parts = new URL(req.url).pathname.split('/').filter(Boolean); // api, requests, id, action
  const [, res, id, action] = parts;
  const m = req.method;
  if (m === 'GET' && res === 'config' && !id) return json({ clientId: process.env.GOOGLE_CLIENT_ID || null });
  if (m === 'GET' && res === 'purge' && !id) { await maybePurge(Date.now()); return json({ ok: true }); }
  if (res !== 'requests' || parts.length > 4) throw new Fail(404, '없는 주소입니다.');
  if (m === 'GET' && !id) return list();
  if (m === 'GET' && !action) return detail(id, req);

  const ip = (await sha('ip:' + (req.headers.get('x-real-ip') || 'local'))).slice(0, 32); // IP 원본은 저장 안 함
  if (action === 'messages') await owned(id, req);
  // 채팅은 방 단위로 제한. 학교 와이파이는 IP가 같을 수 있음
  await limit(action === 'messages' ? 'room:' + id : 'ip:' + ip, 60, '요청이 너무 많습니다. 1분 뒤에 다시 시도하세요.');
  if (m === 'POST' && !id) return create(await readBody(req));
  if (m === 'POST' && action === 'join') {
    // 선배는 로그인이 없으니 방 쓸어담기만 막음
    await limit('join:' + ip, 5, '짧은 시간에 방에 너무 많이 들어갔습니다. 1분 뒤에 다시 시도하세요.');
    return join(id, await readBody(req));
  }
  if (m === 'POST' && action === 'messages') return say(id, req, await readBody(req));
  if (m === 'POST' && action === 'release') return release(id, req);
  if (m === 'DELETE' && id && !action) return remove(id, req);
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
