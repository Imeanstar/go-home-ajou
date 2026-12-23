// 체험판 전용. 서버 대신 메모리에서 동작
{
  const min = 60000, now = Date.now();
  let n = 0;
  const fail = (status, msg) => { throw Object.assign(new Error(msg), { status }); };
  const room = (from, to, fare, seats, wait, note, nicks, made) => ({
    id: 'r' + ++n, status: 'open', from, to, fare, seats, note, at: now - made * min, departAt: now + wait * min,
    members: nicks.map((x) => ({ id: ++n, nick: x, role: 'student' })), msgs: [], me: null,
  });
  const rooms = [
    room('정문 앞', '영통구 망포동', 14000, 3, 10, '', ['첫눈', '수박바'], 21),
    room('팔달관 앞', '장안구 정자동', 19000, 2, 20, '짐이 많습니다', ['귤껍질'], 13),
    room('기숙사 앞', '용인시 상현동', 27000, 1, 5, '', ['새벽반'], 8),
  ];
  const gone = [['정문 앞', '팔달구 인계동', 6], ['도서관 앞', '화성시 반월동', 17]].map(([from, to, m], i) => ({ id: 'g' + i, from, to, at: now - m * min, done: i > 0 }));
  let seniors = 1, gave = 16000; // 예시 집계
  const end = (r) => { if (has(r, 'senior').length) { seniors++; gave += r.fare; } r.status = 'done'; r.msgs = []; };
  const say = (r, m, body) => { const x = { id: ++n, by: m?.id ?? null, role: m?.role || 'sys', nick: m?.nick, body, at: Date.now() }; r.msgs.push(x); return x; };
  const later = (r, ms, fn) => setTimeout(() => { if (rooms.includes(r) && r.status !== 'done') fn(); }, ms);
  const enter = (r, role, nick) => { const m = { id: ++n, nick, role }; r.members.push(m); say(r, null, `${nick}${role === 'senior' ? ' 선배가' : '님이'} 들어왔습니다.`); return m; };
  const has = (r, role) => r.members.filter((m) => m.role === role);
  const view = (r, after = 0) => ({ ...r, role: r.members.find((m) => m.id === r.me).role, host: has(r, 'student')[0]?.id === r.me, members: [...r.members], msgs: r.msgs.filter((x) => x.id > after) });
  const joinSenior = (r) => { if (r.status !== 'open' || has(r, 'senior').length) return; const s = enter(r, 'senior', '가상'); later(r, 900, () => say(r, s, '안녕하세요. 내릴 곳을 알려 주세요.')); };

  window.demoCall = async (method, path, { body } = {}) => {
    await new Promise((r) => setTimeout(r, 120));
    const [, rid, action] = path.split('?')[0].split('/');
    if (body?.who && body.answer !== { student: '종합관', alumni: '김상배' }[body.who]) fail(403, '퀴즈 정답이 아닙니다. 다시 고르세요.');
    const open = rooms.filter((r) => r.status === 'open');
    if (!rid && method === 'GET') return {
      open: open.map((r) => ({ ...r, riders: has(r, 'student').length, senior: !!has(r, 'senior').length, host: has(r, 'student')[0]?.nick })),
      gone: [...rooms.filter((r) => r.status !== 'open').map((r) => ({ ...r, done: r.status === 'done' })), ...gone],
      counts: { open: open.length, waiting: open.reduce((a, r) => a + has(r, 'student').length, 0), gone: rooms.length - open.length + gone.length, seniors, gave },
    };
    if (!rid) {
      const r = room(body.from, body.to, body.fare, body.seats, body.wait, body.note, [], 0);
      r.at = Date.now(); r.departAt = Date.now() + body.wait * min; rooms.push(r);
      const me = { id: ++n, nick: body.nick, role: 'student' };
      r.members.push(me); r.me = me.id; say(r, null, `${me.nick}님이 방을 만들었습니다.`);
      if (r.seats > 1) later(r, 5000, () => { const s = enter(r, 'student', '가상후배'); later(r, 900, () => say(r, s, '저도 같은 방향이에요!')); });
      later(r, 9000, () => joinSenior(r));
      return { id: r.id, token: 'demo', room: view(r) };
    }
    const r = rooms.find((x) => x.id === rid) || fail(404, '없어졌거나 끝난 방입니다.');
    if (method === 'GET') return view(r, Number(path.split('after=')[1]) || 0);
    if (action === 'join') {
      if (r.members.some((m) => m.nick === body.nick)) fail(400, '방에 같은 닉네임이 있습니다. 다른 닉네임을 쓰세요.');
      const first = has(r, 'student')[0], me = enter(r, body.role, body.nick);
      r.me = me.id;
      later(r, 1500, () => say(r, first, body.role === 'senior' ? '안녕하세요! 근처 지하철역에서 내리고 싶어요.' : '반가워요! 어디서 내리세요?'));
      if (body.role === 'student') later(r, 7000, () => joinSenior(r));
      return { id: r.id, token: 'demo', room: view(r) };
    }
    const me = r.members.find((m) => m.id === r.me);
    if (action === 'messages') {
      const x = say(r, me, body.body), s = has(r, 'senior')[0];
      if (s && s !== me && !r.replied) {
        r.replied = true;
        later(r, 1800, () => { say(r, s, '네, 지금 부를게요. (예시 답장)'); });
        later(r, 5000, () => { r.status = 'called'; say(r, null, '가상 선배가 택시를 불렀습니다. 이제 더 들어올 수 없습니다.'); });
      }
      return x;
    }
    if (action === 'call') { r.status = 'called'; say(r, null, '출발합니다. 이제 더 들어올 수 없습니다.'); if (me.role === 'senior') later(r, 8000, () => end(r)); }
    if (action === 'home') { r.members = r.members.filter((m) => m !== me); end(r); }
    if (action === 'leave') { r.members = r.members.filter((m) => m !== me); if (!has(r, 'student').length) rooms.splice(rooms.indexOf(r), 1); }
    return { ok: true };
  };
}
