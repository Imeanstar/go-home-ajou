import { readFileSync, writeFileSync } from 'node:fs';
const at = (f) => new URL(f, import.meta.url);
const bar = '<p style="background:#10182b;color:#fff;padding:10px max(5vw,16px);font-size:15px">체험판입니다. 신청 목록은 예시이고, 입력한 내용은 저장되지 않습니다. 방을 만들면 8초 뒤에 가상 선배가 들어옵니다.</p>';
const html = readFileSync(at('../public/index.html'), 'utf8')
  .replace('<!--DEMO-->', () => `${bar}\n<script>\n${readFileSync(at('fake.js'), 'utf8')}</script>`)
  .replace('<title>집가고싶은아주인</title>', '<title>집가고싶은아주인 체험판</title>');
writeFileSync(at('index.html'), html);
