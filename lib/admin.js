import { createHmac, timingSafeEqual } from 'node:crypto';
import { query, tx } from './db.js';
import { Fail, HOUR, KEEP, json, limit, readBody, sha } from './util.js';

const sign = (exp) => createHmac('sha256', process.env.ADMIN_CODE).update('admin:' + exp).digest('hex');

async function login(ip, body) {
  await limit('admin:' + ip, 10); // 코드 찍어보기 방지
  const secret = process.env.ADMIN_CODE;
  if (!secret || typeof body.code !== 'string' || sha(body.code.trim()) !== sha(secret.trim())) throw new Fail(403, '운영자 코드가 맞지 않습니다.');
  const exp = Date.now() + 12 * HOUR;
  return json({ token: `${exp}.${sign(exp)}`, exp });
}

function guard(req) {
  const [exp, sig] = (req.headers.get('authorization') || '').replace(/^Bearer /, '').split('.');
  if (process.env.ADMIN_CODE && Number(exp) > Date.now() && /^[0-9a-f]{64}$/.test(sig || '')
    && timingSafeEqual(Buffer.from(sig), Buffer.from(sign(exp)))) return;
  throw new Fail(401, '다시 로그인하세요.');
}

async function board() {
  const now = Date.now();
  const r = await query(`SELECT
    (SELECT COALESCE(json_agg(x), '[]') FROM (SELECT id, room_id AS room, reporter, reason, snap, at, resolved_at AS "resolvedAt",
        EXISTS (SELECT 1 FROM rooms WHERE id=room_id AND status<>'done') AS live
      FROM reports ORDER BY resolved_at IS NOT NULL, id DESC LIMIT 100) x) AS reports,
    (SELECT COALESCE(json_agg(x), '[]') FROM (SELECT r.id, status, from_area AS "from", to_area AS "to", fare, note, seats, depart_at AS "departAt",
        created_at AS at, closed_at AS "closedAt",
        (SELECT COALESCE(json_agg(json_build_object('nick', nick, 'role', role) ORDER BY id), '[]') FROM members WHERE room_id=r.id) AS members,
        (SELECT COUNT(*) FROM msgs WHERE room_id=r.id AND role<>'sys') AS talks
      FROM rooms r WHERE from_area IS NOT NULL AND ((status='open' AND expires_at>$1) OR closed_at>$2)
      ORDER BY array_position(ARRAY['open','called','done'], status), created_at DESC LIMIT 300) x) AS rooms,
    (SELECT COUNT(*) FROM rooms WHERE status<>'open') AS total`, [now, now - KEEP]);
  return json(r.rows[0]);
}

export async function admin(req, ip, what, id) {
  const m = req.method;
  if (m === 'POST' && what === 'login') return login(ip, await readBody(req));
  guard(req);
  if (m === 'GET' && !what) return board();
  if (m === 'DELETE' && what === 'rooms' && id) {
    await tx(async (q) => {
      await q('DELETE FROM rooms WHERE id=$1', [id]);
      await q('DELETE FROM members WHERE room_id=$1', [id]);
      await q('DELETE FROM msgs WHERE room_id=$1', [id]);
      await q('UPDATE reports SET resolved_at=$2 WHERE room_id=$1 AND resolved_at IS NULL', [id, Date.now()]);
    });
    return json({ ok: true });
  }
  if (m === 'POST' && what === 'reports' && /^\d+$/.test(id || '')) {
    await query('UPDATE reports SET resolved_at=$2 WHERE id=$1 AND resolved_at IS NULL', [id, Date.now()]);
    return json({ ok: true });
  }
  throw new Fail(404, '없는 주소입니다.');
}
