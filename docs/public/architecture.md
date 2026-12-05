# 구현과 데이터 흐름

공개 데모는 운영 snapshot에서 비공개 이미지를 제외한 파일을 조립합니다. 추천 모듈은 보존 파일과 동일한 바이트입니다. 기본 웹 소스만 실행하는 예전 명령과 최신 overlay 조립을 구분해야 합니다.

| 단계 | 실제 구현 | 역할 |
| --- | --- | --- |
| 입력 | `web/steam-import.mjs`, `reference-input.mjs`, `web/public/steam-selection.mjs` | 소유·플레이·참고 입력의 출처와 수정 구분 |
| 후보 | `candidate-context.mjs`, `web/runtime-releases.mjs` | 릴리스·후보 범위, 보유·참고 게임 제외 |
| 특징 | `feature-data-enrichment-2026-12-03/release-index.json` | 해시로 고정한 특징·질문·매핑 |
| 선호 기록 | `response-profile.mjs`, `development-session.mjs` | 사용자 응답과 객관 사실 분리 |
| 질문 | `question-planner-v2.mjs`, `adaptive-supported-b.mjs` | 필수 공백·남은 예산으로 다음 질문 결정 |
| 판단 | `recommendation.mjs`, `dd-campaign-application.mjs` | supported·caution·insufficient·conflict 판단 |
| 웹 계약 | `staged-budget-deployment-2026-12-04/overrides/service.mjs` | revision, 노출, 선택 연장, 확정 결과·과거 세션 복원 |
| 표시 | 같은 overlay의 `app.js`, `video-expansion-2026-12-04/overrides/` | 결과와 영상 표시; 영상을 추천 판단에 사용하지 않음 |
| 저장·평가 | `user-test/storage.mjs`, 웹 overlay의 `user-study.mjs` | 파일 저장과 동의 평가; 공개 데모의 실제 연구는 비활성화 |

위 경로는 `recommender-mvp/` 아래입니다. 정확한 입력·출력은 [assembly.json](../../recommender-mvp/operating-releases/20261204-reviewed-video-hls-v2/assembly.json)에 있습니다. 기본 파일과 overlay가 같은 이름이어도 manifest가 실제 버전을 결정합니다.

질문 선택과 추천 판정을 분리해 순서 효율을 바꾸더라도 추천 충분성 기준을 함께 바꾸지 않습니다. B는 미래 응답이나 평가용 S*를 실행 시 읽지 않습니다. 12·16의 연장 선택은 결과 확정 전입니다. 이미 확정된 결과·피드백은 연장 때문에 다시 계산하지 않습니다.

Node HTTP 서버와 JSON 파일 저장을 사용하며 별도 데이터베이스·학습 서버·추론 API는 없습니다. 초기 Python 협업 필터는 현재 판단 경로에서 실행하지 않습니다.

별도 공개 진입점 `public-demo/`는 새 synthetic 저장소, loopback, mock/disabled Steam과 외부 미디어 차단 CSP만 지정합니다. 운영 소스·특징·질문·기준 릴리스를 수정하지 않습니다.
