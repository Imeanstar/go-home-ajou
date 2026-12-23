import pg from 'pg';

pg.types.setTypeParser(20, Number); // bigint를 숫자로 받기

const SCHEMA = `
CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'open',  -- open | matched
  nick TEXT, from_area TEXT, to_area TEXT, fare INTEGER, note TEXT,
  junior_hash TEXT,
  user_hash TEXT,  -- 구글 계정 식별용. 이메일은 저장 안 함
  senior_nick TEXT, senior_hash TEXT,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  matched_at BIGINT
);
CREATE INDEX IF NOT EXISTS idx_status ON requests (status, created_at);
CREATE INDEX IF NOT EXISTS idx_user ON requests (user_hash);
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
  pool = new pg.Pool({ connectionString: url, max: 5, idleTimeoutMillis: 5000 });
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

// 첫 요청 때 테이블 생성. 동시에 떠도 한 번만
const init = () => ready ||= run(async (q) => {
  await q('SELECT pg_advisory_xact_lock(7201)');
  await q(SCHEMA);
}).catch((e) => { ready = null; throw e; });

export async function query(q, p) {
  await init();
  return pool.query(q, p);
}

export async function tx(fn) {
  await init();
  return run(fn);
}
