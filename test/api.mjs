// 실행: DATABASE_URL=... npm test (빈 DB)
import assert from 'node:assert/strict';
const API = (process.env.URL_ || 'http://localhost:3000') + '/api';
const call = async (method, path, body, token) => {
  const r = await fetch(API + path, { method, headers: token ? { authorization: 'Bearer ' + token } : {}, body: body && JSON.stringify(body) });
  return { s: r.status, d: await r.json() };
};
const st = { who: 'student', answer: '종합관', near: true };
const al = { who: 'alumni', answer: '김상배' };
const ask = { ...st, nick: '하나', from: '정문', to: '망포동', fare: 12000, seats: 3, wait: 10, note: '' };
const list = async () => (await call('GET', '/rooms')).d;

// 방 만들기 검사
for (const [x, want] of [[{ answer: '다산관' }, 403], [{ who: undefined }, 403], [al, 403], [{ who: 'constructor' }, 403], [{ near: false }, 400], [{ near: 'true' }, 400],
  [{ fare: 5 }, 400], [{ seats: 4 }, 400], [{ wait: -1 }, 400], [{ nick: ' ' }, 400]])
  assert.equal((await call('POST', '/rooms', { ...ask, ...x })).s, want, JSON.stringify(x));

const a = (await call('POST', '/rooms', ask)).d, p = '/rooms/' + a.id;
assert.equal(a.room.host, true);
assert.equal((await list()).counts.waiting, 1);
await call('POST', p + '/messages', { body: '망포역이요' }, a.token);

// 입장 검사. 선배라도 재학생이면 위치 필요
const join = (role, who, nick) => call('POST', p + '/join', { role, nick, ...who });
assert.equal((await join('student', al, '둘')).s, 403);
assert.equal((await join('senior', { ...st, near: undefined }, '선배')).s, 400);
assert.equal((await join('student', st, '하나')).s, 400);
assert.equal((await join('admin', st, '둘')).s, 400);

// 5명이 동시에 와도 학생은 3명까지, 선배는 1명
const js = await Promise.all(['b', 'c', 'd', 'e'].map((n) => join('student', st, n)));
assert.deepEqual(js.map((r) => r.s).sort(), [201, 201, 409, 409]);
const ss = await Promise.all(['s1', 's2', 's3'].map((n) => join('senior', al, n)));
assert.deepEqual(ss.map((r) => r.s).sort(), [201, 409, 409]);
const [b, c] = js.filter((r) => r.s === 201).map((r) => r.d), sr = ss.find((r) => r.s === 201).d;

// 새로 온 사람도 이전 대화를 봄. 목록에는 대화가 안 나감
assert.ok(sr.room.msgs.some((m) => m.body === '망포역이요'));
assert.equal(sr.room.members.length, 4);
assert.ok(!JSON.stringify(await list()).includes('망포역이요'));
for (const t of [undefined, 'nope']) assert.equal((await call('GET', p, null, t)).s, 404);
assert.equal((await call('POST', p + '/messages', { body: '끼어들기' }, 'nope')).s, 404);

// after 뒤만 받기
const sent = await call('POST', p + '/messages', { body: '차량번호는 12가 3456' }, sr.token);
assert.equal(sent.s, 201);
assert.deepEqual((await call('GET', `${p}?after=${sent.d.id - 1}`, null, b.token)).d.msgs.map((m) => m.body), ['차량번호는 12가 3456']);

// 출발: 선배가 있으면 선배만
assert.equal((await call('POST', p + '/home', null, sr.token)).s, 409);
assert.equal((await call('POST', p + '/call', null, a.token)).s, 403);
// 방장이 나가면 다음 학생이 방장, 빈자리는 다시 열림
assert.equal((await call('POST', p + '/leave', null, a.token)).s, 200);
assert.equal((await call('GET', p, null, a.token)).s, 404);
const first = (await call('GET', p, null, b.token)).d.host ? b : c;
assert.equal((await call('GET', p, null, first.token)).d.host, true);
const f = (await join('student', st, 'f')).d;
assert.equal((await call('POST', p + '/call', null, sr.token)).s, 200);
assert.equal((await call('POST', p + '/leave', null, f.token)).s, 200);
assert.equal((await join('student', st, 'g')).s, 409);
assert.equal((await list()).open.length, 0);

// 신고: 이용자는 내용을 못 보고 운영자만 봄
assert.equal((await call('POST', p + '/report', { reason: '욕설이나 불쾌한 말', more: '테스트' }, b.token)).s, 201);
assert.equal((await call('POST', '/rooms/none/report', { reason: '기타' })).s, 404);

// 마지막 학생이 도착해야 방 삭제
assert.equal((await call('POST', p + '/home', null, b.token)).s, 200);
assert.equal((await call('GET', p, null, c.token)).d.status, 'called');
assert.equal((await list()).counts.gave, 0); // 다 내리기 전엔 집계 안 함
assert.equal((await call('POST', p + '/home', null, c.token)).s, 200);
const end = (await call('GET', p, null, sr.token)).d;
assert.deepEqual([end.status, end.msgs, end.note, end.members.length], ['done', [], null, 1]);
assert.equal((await list()).gone[0].done, true);
assert.equal((await call('POST', p + '/home', null, c.token)).s, 404); // 두 번 눌러도 한 번만 집계

// 혼자 만든 방: 선배 없이 출발, 나가면 삭제
const solo = (await call('POST', '/rooms', { ...ask, seats: 1 })).d, q = '/rooms/' + solo.id;
assert.equal((await call('POST', q + '/home', null, solo.token)).s, 409);
assert.equal((await call('POST', q + '/call', null, solo.token)).s, 200);
assert.equal((await call('POST', q + '/home', null, solo.token)).s, 200);
const bye = (await call('POST', '/rooms', ask)).d;
assert.equal((await call('POST', `/rooms/${bye.id}/leave`, null, bye.token)).s, 200);
assert.deepEqual((await list()).counts, { waiting: 0, open: 0, gone: 2, seniors: 1, gave: 12000 }); // 혼자 간 방은 후원 아님

// 운영자
assert.equal((await call('POST', '/admin/login', { code: 'no' })).s, 403);
for (const t of [undefined, 'x.y', '99999999999999.' + '0'.repeat(64), a.token]) assert.equal((await call('GET', '/admin', null, t)).s, 401);
const { token } = (await call('POST', '/admin/login', { code: 'test-admin-1' })).d;
assert.equal((await call('GET', '/admin', null, token.replace(/^\d/, '9'))).s, 401);
const live = (await call('POST', '/rooms', ask)).d;
let bd = (await call('GET', '/admin', null, token)).d;
assert.equal(bd.reports.length, 1);
assert.ok(bd.reports[0].snap.msgs.some((m) => m.body === '망포역이요')); // 방이 없어져도 증거는 남음
assert.ok(!JSON.stringify(bd).includes(sr.token));
assert.equal((await call('DELETE', '/admin/rooms/' + live.id, null, a.token)).s, 401);
assert.equal((await call('DELETE', '/admin/rooms/' + live.id, null, token)).s, 200);
assert.equal((await call('GET', '/rooms/' + live.id, null, live.token)).s, 404);
assert.equal((await call('POST', '/admin/reports/' + bd.reports[0].id, null, token)).s, 200);
bd = (await call('GET', '/admin', null, token)).d;
assert.ok(bd.reports[0].resolvedAt);
// 장난 방을 지우면 집계에서도 빠짐
assert.equal((await call('DELETE', '/admin/' + p.slice(1), null, token)).s, 200);
assert.equal((await list()).counts.gave, 0);
assert.equal((await call('GET', '/x/y/z')).s, 404);
console.log('API 테스트 통과');
