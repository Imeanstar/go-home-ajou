// 실행: DATABASE_URL=... npm test
import assert from 'node:assert/strict';
import { idToken, strangerKey } from './token.mjs';
const URL_ = (process.env.URL_ || 'http://localhost:3000') + '/api/requests';
const api = async (method, path = '', body, headers = {}) => {
  const r = await fetch(URL_ + path, { method, headers, body: body && JSON.stringify(body) });
  return { s: r.status, d: await r.json() };
};
const auth = (t) => ({ authorization: 'Bearer ' + t });
const ask = { credential: idToken(), nick: '후배', from: '정문', to: '망포동', fare: 12000, note: '' };
const give = { nick: '선배' };

const base = (await api('GET')).d.counts;
const now = Date.now() / 1000;
for (const [credential, want] of [
  [undefined, 401], ['x.y.z', 401],
  [idToken({ hd: undefined, email: 'a@gmail.com' }), 403],       // 개인 지메일
  [idToken({ hd: 'evil.com' }), 403],
  [idToken({ email_verified: false }), 403],
  [idToken({ aud: 'other-app' }), 401],
  [idToken({ iss: 'https://evil.com' }), 401],
  [idToken({ exp: now - 10 }), 401],
  [idToken({}, { key: strangerKey }), 401],                      // 서명 위조
  [idToken({}, { alg: 'none' }), 401],
]) assert.equal((await api('POST', '', { ...ask, credential })).s, want);
assert.equal((await api('POST', '', { ...ask, fare: 5 })).s, 400);
const a = await api('POST', '', ask);
assert.equal(a.s, 201);

// 같은 계정이 새로 만들면 이전 방은 사라짐
const a2 = await api('POST', '', ask);
assert.equal((await api('GET', '/' + a.d.id, null, auth(a.d.token))).s, 404);
assert.equal((await api('GET')).d.counts.open, base.open + 1);
Object.assign(a, a2);
const p = '/' + a.d.id;

// 4명이 동시에 눌러도 한 명만
const rs = await Promise.all(Array.from({ length: 4 }, () => api('POST', p + '/join', give)));
assert.equal(rs.filter((r) => r.s === 201).length, 1);
assert.equal(rs.filter((r) => r.s === 409).length, 3);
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
const next = await api('POST', p + '/join', give);
assert.equal(next.s, 201);
assert.deepEqual((await api('GET', p, null, auth(next.d.token))).d.msgs, []);

// 방 쓸어담기 제한 (1분 5회)
assert.equal((await api('POST', p + '/join', give)).s, 429);

assert.equal((await api('DELETE', p, null, { 'x-admin-code': 'no' })).s, 403);
assert.equal((await api('DELETE', p, null, { 'x-admin-code': 'test-admin-1' })).s, 200);
assert.deepEqual((await api('GET')).d.counts, base);
assert.equal((await api('GET', '/x/y/z')).s, 404);
console.log('API 테스트 통과');
