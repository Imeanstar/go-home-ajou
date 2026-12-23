// 체험판 전용. 서버 대신 메모리에서 동작
{
  const min = 60000, now = Date.now(), id = () => Math.random().toString(36).slice(2);
  const row = (nick, from, to, fare, note, m) => ({ id: id(), status: 'open', nick, from, to, fare, note, msgs: [], at: now - m * min });
  const rows = [
    row('첫눈', '정문 앞', '영통구 망포동', 14000, '친구 1명과 같이 탑니다', 21),
    row('귤껍질', '팔달관 앞', '장안구 정자동', 19000, '', 13),
    row('새벽반', '기숙사 앞', '용인시 상현동', 27000, '10분 뒤에 출발할 수 있습니다', 8),
    row('목도리', '정문 앞', '권선구 금곡동', 13000, '', 2),
    ...[['정문 앞', '팔달구 인계동', 6], ['도서관 앞', '화성시 반월동', 17], ['기숙사 앞', '장안구 율전동', 34]]
      .map(([f, t, m]) => ({ ...row('', f, t, 0, '', m), status: 'matched', matchedAt: now - m * min })),
  ];
  const fail = (status, msg) => { throw Object.assign(new Error(msg), { status }); };
  let mid = 0;
  const bot = (r, role, body, ms) => setTimeout(() => r.msgs.push({ id: ++mid, role, body, at: Date.now() }), ms);
  window.demoCall = async (method, path, { body, admin } = {}) => {
    await new Promise((r) => setTimeout(r, 120));
    if (method === 'ADMIN') return admin === '1234' ? { ok: true } : fail(403, '운영자 코드가 맞지 않습니다. 체험판 코드는 1234입니다.');
    const [, rid, action] = path.split('/');
    const r = rows.find((x) => x.id === rid);
    const open = rows.filter((x) => x.status === 'open'), matched = rows.filter((x) => x.status !== 'open');
    if (method === 'GET' && !rid) return {
      open: open.map((x) => ({ ...x })),
      matched: matched.map((x) => ({ ...x, at: x.matchedAt, done: x.status === 'done' })).sort((a, b) => b.at - a.at),
      counts: { open: open.length, matched: matched.length },
    };
    if (body?.who && body.answer !== { student: '종합관', alumni: '김상배' }[body.who]) fail(403, '퀴즈 정답이 아닙니다. 다시 고르세요.');
    if (method === 'POST' && !rid) {
      const n = { ...row(body.nick, body.from, body.to, body.fare, body.note, 0), at: Date.now(), role: 'junior' };
      rows.push(n);
      const come = () => { if (n.status === 'open') Object.assign(n, { status: 'matched', matchedAt: Date.now(), senior: '가상' }), bot(n, 'senior', '안녕하세요. 정확한 목적지를 알려 주세요.', 700); };
      n.come = come; setTimeout(come, 8000);
      return { id: n.id, token: 'demo', room: { ...n, msgs: [] } };
    }
    if (!r) fail(404, '취소되었거나 끝난 신청입니다.');
    if (method === 'GET') return { ...r, msgs: [...r.msgs] };
    if (method === 'DELETE') { rows.splice(rows.indexOf(r), 1); return { ok: true }; }
    if (action === 'join') {
      if (r.status !== 'open') fail(409, '다른 선배가 먼저 들어갔거나 취소된 방입니다.');
      Object.assign(r, { status: 'matched', matchedAt: Date.now(), senior: body.nick });
      bot(r, 'junior', '안녕하세요! 도착지 근처 지하철역 앞으로 부탁드려요.', 1500);
      return { id: r.id, token: 'demo', room: { ...r, msgs: [] } };
    }
    if (action === 'messages') {
      const me = r.role || 'senior', first = !r.msgs.some((m) => m.role === me);
      const sent = { id: ++mid, role: me, body: body.body, at: Date.now() };
      r.msgs.push(sent);
      if (first) bot(r, me === 'junior' ? 'senior' : 'junior', me === 'junior' ? '네, 택시 불렀어요. 5분 뒤에 도착합니다. (예시 답장)' : '고맙습니다! 기다릴게요. (예시 답장)', 1800);
      return sent;
    }
    if (action === 'done') { r.status = 'done'; r.msgs = []; return { ok: true }; }
    if (action === 'release') { r.status = 'open'; r.msgs = []; if (r.come) setTimeout(r.come, 8000); return { ok: true }; }
  };
}
