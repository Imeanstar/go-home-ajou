import pg from 'pg';
import { attachDatabasePool } from '@vercel/functions';

pg.types.setTypeParser(20, Number); // bigint를 숫자로 받기

const SCHEMA = `
CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'open',  -- open 모집 중 | called 출발 | done 모두 도착
  from_area TEXT, to_area TEXT, fare INTEGER, note TEXT,
  seats INTEGER NOT NULL DEFAULT 1,     -- 학생 최대 인원
  depart_at BIGINT,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  closed_at BIGINT
);
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS gave INTEGER; -- 선배가 태워 보낸 요금. 집계용으로 계속 남김
CREATE INDEX IF NOT EXISTS idx_rooms ON rooms (status, created_at);
CREATE TABLE IF NOT EXISTS members (
  id BIGSERIAL PRIMARY KEY,             -- 가장 작은 학생이 방장
  room_id TEXT NOT NULL,
  role TEXT NOT NULL,                   -- student | senior
  nick TEXT NOT NULL,
  hash TEXT NOT NULL,
  at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_members ON members (room_id, id);
CREATE TABLE IF NOT EXISTS msgs (
  id BIGSERIAL PRIMARY KEY,
  room_id TEXT NOT NULL,
  member_id BIGINT,
  role TEXT NOT NULL,                   -- student | senior | sys
  nick TEXT,
  body TEXT NOT NULL,
  at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_msgs ON msgs (room_id, id);
CREATE TABLE IF NOT EXISTS reports (
  id BIGSERIAL PRIMARY KEY,
  room_id TEXT NOT NULL,
  reporter TEXT,                        -- 참가자가 신고하면 닉네임
  reason TEXT NOT NULL,
  snap JSONB NOT NULL,                  -- 신고 시점의 방과 대화
  at BIGINT NOT NULL,
  resolved_at BIGINT
);
CREATE TABLE IF NOT EXISTS limits (key TEXT PRIMARY KEY, win BIGINT NOT NULL, n INTEGER NOT NULL);
`;

let pool, ready;


function connect() {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!url) throw new Error('DATABASE_URL이 없습니다');
  pool = new pg.Pool({ connectionString: url, max: 5, idleTimeoutMillis: 60000, keepAlive: true });
  attachDatabasePool(pool); // 서버가 쉴 때 연결 정리
  pool.on('error', (e) => console.error('db', e.message));
}

async function run(fn) {
  if (!pool) connect();
  const c = await pool.connect();
  let bad;
  try {
    await c.query('BEGIN');
    const r = await fn((q, p) => c.query(q, p));
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch((x) => { bad = x; });
    throw e;
  } finally { c.release(bad); }
}

// 1:1 시절 테이블(requests, messages)의 방을 새 구조로 옮김
export async function moveOld(q) {
  if (!(await q(`SELECT to_regclass('requests') AS t`)).rows[0].t) return;
  await q('SELECT pg_advisory_xact_lock(7201)');
  for (const r of (await q('DELETE FROM requests RETURNING *')).rows) {
    const live = r.status !== 'done' && r.junior_hash;
    await q(`INSERT INTO rooms (id, status, from_area, to_area, fare, note, seats, depart_at, created_at, expires_at, closed_at)
      VALUES ($1,$2,$3,$4,$5,$6,1,NULL,$7,$8,$9)`, [r.id, live ? 'open' : 'done', r.from_area, r.to_area, r.fare, r.note,
      r.created_at, r.matched_at ? r.matched_at + 24 * 3600e3 : r.expires_at, live ? null : r.matched_at]);
    const ids = {};
    for (const [old, role, nick, hash] of [['junior', 'student', r.nick, live && r.junior_hash], ['senior', 'senior', r.senior_nick, r.senior_hash]])
      if (hash) ids[old] = (await q('INSERT INTO members (room_id, role, nick, hash, at) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [r.id, role, nick || '선배', hash, r.created_at])).rows[0].id;
    if (live) await q(`INSERT INTO msgs (room_id, member_id, role, nick, body, at)
      SELECT request_id, CASE role WHEN 'junior' THEN $2::bigint ELSE $3::bigint END, CASE role WHEN 'junior' THEN 'student' ELSE 'senior' END,
        CASE role WHEN 'junior' THEN $4 ELSE $5 END, body, at FROM messages WHERE request_id=$1 ORDER BY id`,
      [r.id, ids.junior ?? null, ids.senior ?? null, r.nick, r.senior_nick]);
    await q('DELETE FROM messages WHERE request_id=$1', [r.id]);
  }
}

// 테이블이나 열이 없을 때만 생성. 평소엔 확인 비용 없음
const init = () => ready ||= run(async (q) => {
  await q('SELECT pg_advisory_xact_lock(7201)');
  await q(SCHEMA);
  await moveOld(q);
}).finally(() => { ready = null; });

async function withTables(fn) {
  try { return await fn(); } catch (e) {
    if (!['42P01', '42703'].includes(e.code)) throw e;
    await init();
    return fn();
  }
}

export function query(q, p) {
  if (!pool) connect();
  return withTables(() => pool.query(q, p));
}

export const tx = (fn) => withTables(() => run(fn));
