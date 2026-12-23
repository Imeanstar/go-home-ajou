import pg from 'pg';
import { attachDatabasePool } from '@vercel/functions';

pg.types.setTypeParser(20, Number); // bigint를 숫자로 받기

const SCHEMA = `
CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'open',  -- open | matched | done
  nick TEXT, from_area TEXT, to_area TEXT, fare INTEGER, note TEXT,
  junior_hash TEXT,
  senior_nick TEXT, senior_hash TEXT,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  matched_at BIGINT
);
CREATE INDEX IF NOT EXISTS idx_status ON requests (status, created_at);
CREATE TABLE IF NOT EXISTS messages (
  id BIGSERIAL PRIMARY KEY,
  request_id TEXT NOT NULL,
  role TEXT NOT NULL,  -- junior | senior
  body TEXT NOT NULL,
  at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_room ON messages (request_id, id);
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

// 테이블이 없을 때만 생성. 평소엔 확인 비용 없음
const init = () => ready ||= run(async (q) => {
  await q('SELECT pg_advisory_xact_lock(7201)');
  await q(SCHEMA);
}).finally(() => { ready = null; });

async function withTables(fn) {
  try { return await fn(); } catch (e) {
    if (e.code !== '42P01') throw e;
    await init();
    return fn();
  }
}

export function query(q, p) {
  if (!pool) connect();
  return withTables(() => pool.query(q, p));
}

export const tx = (fn) => withTables(() => run(fn));
