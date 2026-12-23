# 집가고싶은아주인

후배가 방을 만들면 선배가 1:1 채팅방에 들어가 택시를 대신 불러 줍니다. Vercel + Postgres(Neon)로 동작합니다.

- 후배(재학생): 아주대 구글 계정(@ajou.ac.kr)으로 로그인해야 방을 만들 수 있습니다.
- 선배: 로그인 없이 들어갑니다. 신원은 확인하지 않습니다.

## 배포

1. 이 폴더를 GitHub 저장소에 올립니다.
2. vercel.com에서 GitHub로 가입하고, Add New → Project에서 저장소를 Import한 뒤 Deploy를 누릅니다.
3. 프로젝트의 Storage 탭에서 Neon(Postgres)을 만들고 연결합니다. DATABASE_URL이 자동으로 들어갑니다. 지역은 가까운 곳(싱가포르 등)을 고릅니다.
4. Settings → Environment Variables에 아래 두 개를 넣습니다.
   - GOOGLE_CLIENT_ID: 아래 "구글 로그인" 참고
   - ADMIN_CODE: 운영자 코드. 추측하기 어렵게 길게
5. Deployments에서 Redeploy를 누릅니다. 테이블은 첫 접속 때 자동으로 생깁니다.

## 구글 로그인

1. console.cloud.google.com에서 프로젝트를 만듭니다.
2. Google 인증 플랫폼에서 앱을 등록합니다. 대상은 "외부"로 하고, 앱을 게시(프로덕션)합니다.
3. 클라이언트를 만듭니다. 유형은 "웹 애플리케이션"입니다.
4. "승인된 자바스크립트 원본"에 배포 주소(https://....vercel.app)를 넣습니다. 로컬에서도 쓰려면 http://localhost 와 http://localhost:3000 도 넣습니다.
5. 클라이언트 ID를 Vercel 환경 변수 GOOGLE_CLIENT_ID에 넣습니다. 보안 비밀번호는 쓰지 않습니다.

클라이언트 ID가 없으면 방을 만들 수 없습니다. ADMIN_CODE가 없으면 운영자 삭제가 거절됩니다.

## 로컬 실행

    npm install
    cp .env.example .env           # DATABASE_URL 채우기
    npm run dev                    # http://localhost:3000
    DATABASE_URL=postgres://... npm test   # 빈 DB를 쓰세요

## 동작

- 한 사람이 기다리는 방은 하나입니다. 새로 만들면 이전 방은 사라집니다.
- 방은 6시간 동안 매칭이 없으면 사라집니다. 방 하나에 선배 한 명만 들어갑니다.
- 선배가 바뀌면 이전 대화를 지웁니다.
- 매칭 정보와 대화는 24시간 뒤에 볼 수 없게 됩니다. DB에서는 그 뒤 누가 접속할 때, 아무도 없으면 하루 한 번 도는 작업이 지웁니다. 누적 매칭 수만 남습니다.
- 이메일과 이름은 저장하지 않습니다. 구글 계정 식별값의 해시만 방과 함께 두고 같이 지웁니다.
- DB에 접근하는 운영자는 24시간 안의 대화를 읽을 수 있습니다.
- `npm run demo`는 서버 없는 체험판 `demo/index.html`을 만듭니다.
