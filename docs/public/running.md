# 실행과 테스트의 범위

## 공개 checkout

Node.js 24.11.1에서 추가 패키지 설치 없이 실행합니다.

```sh
node public-demo/start.mjs
node --test public-demo/smoke.test.mjs
node tools/publication/check.mjs
```

기본 포트는 3310이고 `--port 0`이면 빈 포트를 선택합니다. 시작 메시지의 URL을 사용합니다. `--steam mock`은 실제 조회 없이 고정 개발 입력을, `--steam disabled`는 수동 입력을 사용합니다. API 키·환경 파일·기존 세션·외부 아카이브는 읽지 않습니다. 매 실행 새 `local/public-demo-*`는 Git에서 제외됩니다.

수동 참고·보유 게임 선택, 선호 질문, B 정책, 12→16→20, 결과 이유·우려를 확인할 수 있습니다. 실제 연구 동의·평가 수집은 꺼져 있습니다. 프로필 주소 안내의 텍스트는 남고 비공개 안내 이미지는 없습니다. 공식 영상·외부 그림은 데모 CSP에서 차단됩니다.

공개 테스트는 입력을 코드에서 새로 만들고 30게임 로드·보유 제외·mock·예산 연장·설명·미디어 차단을 HTTP로 확인합니다. 실제 응답 fixture를 이름만 바꿔 사용하지 않습니다. 정확한 운영 빌드에 private input이 빠지면 실패하는 것도 확인합니다. 실제 브라우저·모바일 사용자 연구를 대체하는 검사는 아닙니다.

## 정확한 운영 재현

[운영 안내](../../recommender-mvp/operating-releases/README.md)의 source build와 snapshot restore를 유지합니다. `PRIVATE_INPUTS`는 별도로 공급한 이미지 입력 경로입니다.

```sh
node recommender-mvp/operating-releases/build.mjs build --output local/exact-build --private-inputs PRIVATE_INPUTS --start-check
node recommender-mvp/operating-releases/build.mjs restore --output local/exact-restore --private-inputs PRIVATE_INPUTS --start-check
node recommender-mvp/operating-releases/build.mjs verify --output local/exact-build --start-check
```

출력은 새 디렉터리여야 합니다. 175개 파일과 기존 RELEASE.json을 재현합니다. 공개 데모 161개를 운영 릴리스로 표시하지 않습니다. 소스 158개·snapshot 160개·pinned JSON 89개는 공개 후보이고 이미지 14개는 제외합니다. private input을 내려받는 공개 URL은 제공하지 않습니다.

## 전체 로컬 검사와 역사 실험

925개 회귀와 22개 운영 검사는 별도 역사 fixture, 승인된 개발 입력, 이전 참조 릴리스와 private 이미지가 필요합니다. 공개한 테스트 코드가 모두 공개 checkout에서 실행된다는 뜻은 아닙니다.

`npm run test:recommend:production`은 과거 고정 정책 경로 검사까지 포함하는 소유자용 전체 보존 명령입니다. 저장소 정리 3단계에서는 비교 정책을 재실행하지 않고 기존 925·22와 빌드·복원만 따로 검증했습니다. 이후 README·기술 문서 보완에서는 소스·데이터·테스트가 바뀌지 않은 것을 확인해 그 근거를 재사용하고 공개 smoke와 문서 검사만 수행합니다. 루트 package.json의 기존 명령과 엔진 표기는 역사 계약으로 보존했으며 이번 검증은 Node 24.11.1을 사용합니다.

초기 Python 실험에는 CSV·Python 환경이, 경험 회상·공통 특징·B 결과 재집계에는 private fixed input·큰 결과가 필요합니다. 먼저 [복원 계약](ARCHIVE.md)과 runner 입력을 확인합니다. 원본 없이 새 결과를 만들어 과거 결과와 같다고 표시하지 않습니다. 유료 추출·실제 Steam 조회·새 정책 비교는 기본 실행 절차가 아닙니다.
