# 집가고싶은아주인

후배가 방을 만들면 선배가 1:1 채팅방에 들어가 택시를 대신 불러 줍니다. Vercel + Postgres(Neon)로 동작합니다.

- 방 만들기: 재학생 퀴즈를 맞혀야 합니다.
- 방 들어가기: 재학생 퀴즈나 졸업생 퀴즈를 맞혀야 합니다.
- 퀴즈는 가벼운 확인입니다. 신원을 보증하지 않습니다.
- 문제를 바꾸려면 public/index.html의 QUIZ와 lib/app.js의 ANSWER를 같이 고칩니다. demo/fake.js에도 정답이 있습니다.

## 배포

1. 이 폴더를 GitHub 저장소에 올립니다.
2. vercel.com에서 GitHub로 가입하고, Add New → Project에서 저장소를 Import한 뒤 Deploy를 누릅니다.
3. 프로젝트의 Storage 탭에서 Neon(Postgres)을 만들고 연결합니다. DATABASE_URL이 자동으로 들어갑니다. vercel.json의 regions는 DB와 같은 지역으로 맞춥니다. 지금은 미국 동부(iad1)입니다. /api/health에서 DB 지역과 왕복 시간을 볼 수 있습니다.
4. Settings → Environment Variables에 ADMIN_CODE(운영자 코드)를 넣습니다. 추측하기 어렵게 길게 정합니다. 없으면 운영자 삭제가 거절됩니다.
5. Deployments에서 Redeploy를 누릅니다. 테이블은 첫 접속 때 자동으로 생깁니다.

## 로컬 실행

    npm install
    cp .env.example .env           # DATABASE_URL 채우기
    npm run dev                    # http://localhost:3000
    DATABASE_URL=postgres://... npm test   # 빈 DB를 쓰세요

## 동작

- 방은 6시간 동안 매칭이 없으면 사라집니다. 방 하나에 선배 한 명만 들어갑니다.
- 후배가 "집에 도착했어요"를 누르면 방과 대화가 바로 지워집니다. 매칭 완료 목록에는 출발, 도착 동네만 남습니다.
- 선배가 바뀌면 이전 대화를 지웁니다.
- 매칭 정보와 대화는 24시간 뒤에 볼 수 없게 됩니다. DB에서는 그 뒤 누가 접속할 때, 아무도 없으면 하루 한 번 도는 작업이 지웁니다. 누적 매칭 수만 남습니다.
- 로그인이 없습니다. 방을 만든 브라우저에서만 취소할 수 있습니다.
- DB에 접근하는 운영자는 24시간 안의 대화를 읽을 수 있습니다.
- `npm run demo`는 서버 없는 체험판 `demo/index.html`을 만듭니다.
