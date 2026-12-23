import { createHash } from 'node:crypto';
import { query } from './db.js';

export const HOUR = 3600e3;
export const KEEP = 24 * HOUR; // 출발한 방 보관 시간

export class Fail extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}

export const json = (data, status = 200) =>
  Response.json(data, { status, headers: { 'cache-control': 'no-store' } });

export const sha = (s) => createHash('sha256').update(s).digest('hex');

export function text(v, name, max, required = true) {
  const s = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
  if (required && !s) throw new Fail(400, `${name}을(를) 입력하세요.`);
  if (s.length > max) throw new Fail(400, `${name}은(는) ${max}자까지 쓸 수 있습니다.`);
  return s;
}

export async function readBody(req) {
  const raw = await req.text();
  if (raw.length > 5000) throw new Fail(413, '내용이 너무 깁니다.');
  try {
    const b = JSON.parse(raw);
    if (b && typeof b === 'object') return b;
  } catch {}
  throw new Fail(400, '요청 형식이 잘못되었습니다.');
}

// 1분 단위 횟수 제한
export async function limit(key, max, msg = '요청이 너무 많습니다. 1분 뒤에 다시 시도하세요.') {
  const r = await query(`INSERT INTO limits (key, win, n) VALUES ($1,$2,1) ON CONFLICT (key) DO UPDATE
    SET n = CASE WHEN limits.win=EXCLUDED.win THEN limits.n+1 ELSE 1 END, win=EXCLUDED.win RETURNING n`,
    [key, Math.floor(Date.now() / 60e3)]);
  if (r.rows[0].n > max) throw new Fail(429, msg);
}
