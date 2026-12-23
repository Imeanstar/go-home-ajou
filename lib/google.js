// 구글 ID 토큰 검증
const CERTS = 'https://www.googleapis.com/oauth2/v3/certs';
let cache = { at: 0, keys: [] };

const b64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const part = (s) => JSON.parse(new TextDecoder().decode(b64(s)));

async function googleKey(kid) {
  const age = Date.now() - cache.at;
  const hit = cache.keys.find((k) => k.kid === kid);
  if (hit && age < 3600e3) return hit;
  if (hit || age > 60e3) { // 모르는 kid로 계속 찔러도 1분에 한 번만 조회
    const r = await fetch(CERTS);
    if (!r.ok) throw new Error('구글 인증키 조회 실패 ' + r.status);
    cache = { at: Date.now(), keys: (await r.json()).keys };
  }
  return cache.keys.find((k) => k.kid === kid);
}

// 문제 있으면 null
export async function verify(token, clientId, domain, testKeys) {
  if (!clientId || typeof token !== 'string') return null;
  const seg = token.split('.');
  if (seg.length !== 3) return null;
  let head, c, sig;
  try { head = part(seg[0]); c = part(seg[1]); sig = b64(seg[2]); } catch { return null; }
  if (head?.alg !== 'RS256' || !c) return null;
  const jwk = testKeys ? testKeys.find((k) => k.kid === head.kid) : await googleKey(head.kid);
  if (!jwk) return null;
  const alg = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e }, alg, false, ['verify']);
  if (!(await crypto.subtle.verify(alg, key, sig, new TextEncoder().encode(seg[0] + '.' + seg[1])))) return null;
  const now = Date.now() / 1000;
  if (c.aud !== clientId || !['https://accounts.google.com', 'accounts.google.com'].includes(c.iss)) return null;
  if (!(c.exp > now) || !c.sub) return null;
  // hd는 학교 Workspace 계정에만 붙음
  return { sub: c.sub, ok: c.hd === domain && c.email_verified === true };
}
