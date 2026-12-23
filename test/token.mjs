import { generateKeyPairSync, sign } from 'node:crypto';

// run.mjs가 키를 만들어 서버와 테스트에 넘김
const made = process.env.TEST_KEY ? null : generateKeyPairSync('rsa', { modulusLength: 2048 });
const testKey = process.env.TEST_KEY || made.privateKey.export({ type: 'pkcs8', format: 'pem' });
export const serverEnv = made && {
  GOOGLE_CLIENT_ID: 'test-client', ADMIN_CODE: 'test-admin-1', TEST_KEY: testKey,
  TEST_JWKS: JSON.stringify([{ ...made.publicKey.export({ format: 'jwk' }), kid: 'test' }]),
};
export const strangerKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

export function idToken(claims = {}, { key = testKey, alg = 'RS256' } = {}) {
  const body = enc({ alg, kid: 'test' }) + '.' + enc({
    iss: 'https://accounts.google.com', aud: 'test-client', sub: '1001', hd: 'ajou.ac.kr',
    email: 'test@ajou.ac.kr', email_verified: true, exp: Math.floor(Date.now() / 1000) + 3600, ...claims,
  });
  return body + '.' + sign('sha256', Buffer.from(body), key).toString('base64url');
}
