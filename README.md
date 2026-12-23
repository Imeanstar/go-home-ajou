# 집가고싶은아주인

같은 방향의 학생이 최대 3명까지 한 방에 모이고, 선배 한 명이 들어와 택시를 불러 줍니다. Vercel + Postgres(Neon)로 동작합니다.

- 방 만들기, 같이 타기: 재학생 퀴즈를 맞히고 학교 중심에서 500m 안에 있어야 합니다.
- 택시 불러주기: 재학생이나 졸업생 퀴즈를 맞혀야 합니다. 재학생은 위치도 확인합니다.
- 위치는 휴대폰에서 계산하고 좌표는 서버로 보내지 않습니다. 개발자 도구로 속일 수 있습니다. 중심과 반지름은 public/index.html의 AJOU에 있습니다.
- /admin에 로그인한 기기는 시험할 수 있게 위치 확인을 건너뜁니다.
- 퀴즈는 가벼운 확인입니다. 신원을 보증하지 않습니다.
- 문제를 바꾸려면 public/index.html의 QUIZ와 lib/app.js의 ANSWER를 같이 고칩니다. demo/fake.js에도 정답이 있습니다.

## 배포

1. 이 폴더를 GitHub 저장소에 올립니다.
2. vercel.com에서 GitHub로 가입하고, Add New → Project에서 저장소를 Import한 뒤 Deploy를 누릅니다.
3. 프로젝트의 Storage 탭에서 Neon(Postgres)을 만들고 연결합니다. DATABASE_URL이 자동으로 들어갑니다. vercel.json의 regions는 DB와 같은 지역으로 맞춥니다. 지금은 미국 동부(iad1)입니다. /api/health에서 DB 지역과 왕복 시간을 볼 수 있습니다.
4. Settings → Environment Variables에 ADMIN_CODE(운영자 코드)를 넣습니다. 추측하기 어렵게 길게 정합니다. 없으면 /admin에 들어갈 수 없습니다.
5. Deployments에서 Redeploy를 누릅니다. 테이블은 첫 접속 때 자동으로 생깁니다.

## 로컬 실행

    npm install
    cp .env.example .env           # DATABASE_URL 채우기
    npm run dev                    # http://localhost:3000
    DATABASE_URL=postgres://... npm test   # 빈 DB를 쓰세요

## 동작

- 선배가 "택시 불렀어요"를 누르기 전까지 학생이 더 들어올 수 있습니다. 선배가 없으면 방장이 출발시킵니다.
- 방장이 나가면 다음 학생이 방장이 됩니다. 나중에 들어온 사람도 이전 대화를 봅니다.
- 마지막 학생이 "집에 도착했어요"를 누르면 방과 대화가 바로 지워집니다. 출발 완료 목록에는 동네 이름만 24시간 남습니다.
- 출발하지 않은 방은 6시간, 출발한 방은 24시간 뒤에 볼 수 없게 됩니다. DB에서는 그 뒤 누가 접속할 때, 아무도 없으면 하루 한 번 도는 작업이 지웁니다. 누적 출발 수만 남습니다.
- 로그인이 없습니다. 방에 들어간 브라우저에서만 그 방을 볼 수 있습니다.
- /admin 대시보드에서 신고와 방을 관리합니다. 5초마다 새로 읽습니다. 대화는 신고된 것만 보이고 7일 뒤 지워집니다.
- DB에 접근하는 운영자는 지워지기 전의 모든 대화를 읽을 수 있습니다.
- lib/old.js와 lib/db.js의 moveOld는 1:1 버전에서 넘어오는 용도입니다.
- `npm run demo`는 서버 없는 체험판 `demo/index.html`을 만듭니다.
