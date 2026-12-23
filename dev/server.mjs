// 로컬 실행용. 배포에는 안 쓰임
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import api from '../api/index.js';

const port = Number(process.env.PORT || 3000);
createServer(async (q, r) => {
  if (q.url.startsWith('/api/')) {
    const chunks = [];
    for await (const c of q) chunks.push(c);
    const res = await api.fetch(new Request(`http://localhost:${port}${q.url}`, {
      method: q.method, headers: q.headers, body: chunks.length ? Buffer.concat(chunks) : undefined,
    }));
    r.writeHead(res.status, Object.fromEntries(res.headers));
    return r.end(await res.text());
  }
  const page = { '/': 'index', '/admin': 'admin' }[q.url];
  if (!page) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  r.end(await readFile(new URL(`../public/${page}.html`, import.meta.url)));
}).listen(port, () => console.log(`http://localhost:${port}`));
