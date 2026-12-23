// 업데이트 전 화면을 열어 둔 사람용. 이용자가 다 새로고침하면 지워도 됨
import { query } from './db.js';
import { Fail, KEEP, json, readBody } from './util.js';

const RELOAD = '새 버전이 나왔습니다. 화면을 새로고침하세요.';

export async function old(req, id, action, hash, { say, leave }) {
  const m = req.method, now = Date.now();
  if (m === 'GET' && !id) {
    const open = (await query(`SELECT r.id, m.nick, from_area AS "from", to_area AS "to", fare, note, created_at AS at FROM rooms r
      JOIN LATERAL (SELECT nick FROM members WHERE room_id=r.id AND role='student' ORDER BY id LIMIT 1) m ON true
      WHERE status='open' AND expires_at>$1 ORDER BY created_at`, [now])).rows;
    return json({ open, matched: [], counts: { open: open.length, matched: 0 } });
  }
  if (!id) throw new Fail(409, RELOAD);
  if (m === 'GET') {
    const r = (await query(`SELECT r.*, me.role AS my,
        (SELECT nick FROM members WHERE room_id=r.id AND role='student' ORDER BY id LIMIT 1) AS nick,
        (SELECT nick FROM members WHERE room_id=r.id AND role='senior') AS senior,
        (SELECT COALESCE(json_agg(json_build_object('id', id, 'role', CASE role WHEN 'senior' THEN 'senior' ELSE 'junior' END, 'body', body, 'at', at) ORDER BY id), '[]')
          FROM msgs WHERE room_id=r.id AND role<>'sys') AS msgs
      FROM rooms r JOIN members me ON me.room_id=r.id AND me.hash=$2
      WHERE r.id=$1 AND ((status='open' AND expires_at>$3) OR closed_at>$4)`, [id, hash, now, now - KEEP])).rows[0];
    if (!r) throw new Fail(404, '취소되었거나 끝난 신청입니다.');
    const status = r.status === 'done' ? 'done' : r.senior || r.status === 'called' ? 'matched' : 'open';
    return json({
      id, status, role: r.my === 'senior' ? 'senior' : 'junior', nick: r.nick, from: r.from_area, to: r.to_area,
      fare: r.fare, note: r.note, at: r.created_at, senior: r.senior, msgs: status === 'matched' ? r.msgs : [],
    });
  }
  if (action === 'messages') {
    const d = await (await say(id, hash, await readBody(req))).json();
    return json({ ...d, role: d.role === 'senior' ? 'senior' : 'junior' }, 201);
  }
  if (action === 'done') return leave(id, hash, true);
  if (m === 'DELETE') return leave(id, hash, false);
  if (action === 'release') {
    const me = (await query('SELECT role FROM members WHERE room_id=$1 AND hash=$2', [id, hash])).rows[0];
    if (me?.role === 'senior') return leave(id, hash, false);
  }
  throw new Fail(409, RELOAD);
}
