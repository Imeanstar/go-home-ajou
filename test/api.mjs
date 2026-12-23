// 실행: DATABASE_URL=... npm test
import assert from 'node:assert/strict';
const URL_ = (process.env.URL_ || 'http://localhost:3000') + '/api/requests';
const api = async (method, path = '', body, headers = {}) => {
  const r = await fetch(URL_ + path, { method, headers, body: body && JSON.stringify(body) });
  return { s: r.status, d: await r.json() };
};
const auth = (t) => ({ authorization: 'Bearer ' + t });
const ask = { who: 'student', answer: '종합관', nick: '후배', from: '정문', to: '망포동', fare: 12000, note: '' };
const give = { who: 'alumni', answer: '김상배', nick: '선배' };

const base = (await api('GET')).d.counts;
// 방 만들기는 재학생 문제만
for (const x of [{ answer: '다산관' }, { answer: undefined }, { who: undefined }, { who: 'alumni', answer: '김상배' }, { who: 'constructor' }])
  assert.equal((await api('POST', '', { ...ask, ...x })).s, 403);
assert.equal((await api('POST', '', { ...ask, fare: 5 })).s, 400);
const a = await api('POST', '', ask);
assert.equal(a.s, 201);

const p = '/' + a.d.id;

assert.equal((await api('POST', p + '/join', { ...give, answer: '최기주' })).s, 403);

// 3명이 동시에 눌러도 한 명만
const rs = await Promise.all(Array.from({ length: 3 }, () => api('POST', p + '/join', give)));
assert.equal(rs.filter((r) => r.s === 201).length, 1);
assert.equal(rs.filter((r) => r.s === 409).length, 2);
const sup = rs.find((r) => r.s === 201).d.token;

// 대화는 당사자 둘만
const jr = auth(a.d.token), sr = auth(sup);
const say = (h, body) => api('POST', p + '/messages', { body }, h);
assert.equal((await say(jr, '망포역 3번 출구')).s, 201);
assert.equal((await say(sr, '택시 불렀어요')).s, 201);
assert.equal((await say(auth('nope'), '끼어들기')).s, 404);
assert.equal((await say(jr, ' ')).s, 400);
assert.equal((await say(jr, 'a'.repeat(301))).s, 400);
assert.ok(!JSON.stringify((await api('GET')).d).includes('망포역'));
assert.equal((await api('GET', p)).s, 404);
assert.equal((await api('GET', p, null, auth('nope'))).s, 404);
const room = (await api('GET', p, null, sr)).d;
assert.deepEqual(room.msgs.map((m) => m.role), ['junior', 'senior']);
assert.equal(room.role, 'senior');
assert.equal((await api('DELETE', p, null, sr)).s, 403);

// 선배가 바뀌면 이전 대화는 안 보임
assert.equal((await api('POST', p + '/release', null, jr)).s, 200);
assert.equal((await api('GET', p, null, sr)).s, 404);
assert.equal((await say(sr, '늦은 메시지')).s, 404);
assert.equal((await say(jr, '빈 방')).s, 409);
const next = await api('POST', p + '/join', { ...give, who: 'student', answer: '종합관' }); // 재학생 선배
assert.equal(next.s, 201);
assert.deepEqual((await api('GET', p, null, auth(next.d.token))).d.msgs, []);

// 도착하면 방과 대화 삭제, 완료 기록만 남음
const nx = auth(next.d.token);
assert.equal((await say(jr, '도착 전 대화')).s, 201);
assert.equal((await api('POST', p + '/done', null, nx)).s, 404); // 선배는 못 끝냄
assert.equal((await api('POST', p + '/done', null, jr)).s, 200);
assert.equal((await api('POST', p + '/done', null, jr)).s, 404);
assert.equal((await api('GET', p, null, jr)).s, 404);
const after = (await api('GET', p, null, nx)).d;
assert.deepEqual([after.status, after.msgs, after.nick], ['done', [], null]);
assert.equal((await say(nx, '끝난 방')).s, 409);
assert.equal((await api('POST', p + '/release', null, nx)).s, 409);
const l = (await api('GET')).d;
assert.equal(l.counts.matched, base.matched + 1);
assert.equal(l.matched.find((x) => x.id === a.d.id).done, true);

// 방 쓸어담기 제한 (1분 5회). 여기까지 4번 들어감
assert.equal((await api('POST', p + '/join', give)).s, 409);
assert.equal((await api('POST', p + '/join', give)).s, 429);

const adm = async (h) => (await fetch(URL_.replace('requests', 'admin'), { method: 'POST', headers: h })).status;
assert.equal(await adm({}), 403);
assert.equal(await adm({ 'x-admin-code': 'no' }), 403);
assert.equal(await adm({ 'x-admin-code': 'test-admin-1' }), 200);
assert.equal((await api('DELETE', p, null, { 'x-admin-code': 'no' })).s, 403);
assert.equal((await api('DELETE', p, null, { 'x-admin-code': 'test-admin-1' })).s, 200);
assert.deepEqual((await api('GET')).d.counts, base);
assert.equal((await api('GET', '/x/y/z')).s, 404);
console.log('API 테스트 통과');
