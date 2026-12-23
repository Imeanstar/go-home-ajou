// DATABASE_URL로 준 빈 DB에 서버를 띄우고 API를 시험
import { spawn } from 'node:child_process';
import { serverEnv } from './token.mjs';

const port = process.env.PORT || '3100';
const env = { ...process.env, ...serverEnv, PORT: port, URL_: `http://localhost:${port}` };
const srv = spawn('node', ['dev/server.mjs'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((ok) => srv.stdout.once('data', ok));
const t = spawn('node', [process.argv[2] || 'test/api.mjs'], { env, stdio: 'inherit' });
t.on('exit', (c) => { srv.kill(); process.exit(c ?? 1); });
