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

## 질문 중에도 판단하는 반복 구조

[README의 Mermaid 흐름도](../../README.md#질문-선택과-추천-판단을-분리한-구조)는 최종 결과만 계산하는 선형 흐름이 아닙니다. `AdaptiveQuestionsV2.report()`는 기존 `recommendWithDDCampaignReview()`를 호출하고 `plan()`은 현재 판정·필수 공백을 읽습니다. 새 응답을 기록하면 다음 `plan()`에서 갱신된 판단을 이용합니다. `SupportedFirstQuestions.report()`의 캐시는 응답 프로필 revision이 바뀌면 갱신됩니다.

B의 `potential()`은 응답을 복제한 별도 상태에서 아직 답하지 않은 필수 사용자 정보만 긍정으로 가정해 기존 판단 엔진을 호출합니다. 이미 관찰한 unknown·neutral·avoid는 유지하고 데이터·계약 공백을 긍정으로 채우지 않습니다. 이는 남은 예산 내 유효한 확인 대안의 검사이며 미래 실제 답이나 호감 확률 예측이 아닙니다. 가정 상태를 실제 선호 기록에 저장하지 않습니다.

흐름도의 후보·특징·선호 기록→판단→공백→질문→응답 반복은 이 호출 관계를 나타냅니다. 남은 예산은 새 질문의 **노출 수**로 계산하며 답변 수정이나 불러온 기존 응답을 새 질문으로 중복 계산하지 않습니다. 결과 확정 후 이유·피드백 저장은 이 반복과 구분합니다. 공개 데모에서는 실제 연구 수집을 끕니다.

질문 선택과 추천 판정을 분리해 순서 효율을 바꾸더라도 추천 충분성 기준을 함께 바꾸지 않습니다. B는 미래 응답이나 평가용 S*를 실행 시 읽지 않습니다. 12·16의 연장 선택은 결과 확정 전입니다. 이미 확정된 결과·피드백은 연장 때문에 다시 계산하지 않습니다.

Node HTTP 서버와 JSON 파일 저장을 사용하며 별도 데이터베이스·학습 서버·추론 API는 없습니다. 초기 Python 협업 필터는 현재 판단 경로에서 실행하지 않습니다.

별도 공개 진입점 `public-demo/`는 새 synthetic 저장소, loopback, mock/disabled Steam과 외부 미디어 차단 CSP만 지정합니다. 운영 소스·특징·질문·기준 릴리스를 수정하지 않습니다.

<a id="feature-model"></a>
## D1~D6가 태그와 다른 점

다음은 화면의 차원 명칭과 기존 v0.10 구조를 연결한 설명입니다. 새 차원이나 새 필드를 추가한 것이 아닙니다.

| 차원 | 명칭과 확인하는 내용 |
| --- | --- |
| D1 | 조작 방식: 플레이어가 직접 수행하는 입력·조작과 그 범위 |
| D2 | 전투·시간 진행 방식: 실시간·차례 등 행동과 시간의 관계 |
| D3 | 주요 활동: 실제로 수행하는 활동과 게임별 전체 핵심 경험 |
| D4 | 아이템·능력 구성: 성장 대상·행위·국면·결과. 획득·교체·강화와 능력 변화·구성 맥락을 구분 |
| D5 | 도전과 성장: 도전 단위·사건·지속·접근 조건. 실패·포기 등 사건별 손실·유지, 다음 도전의 해금·성장을 구분 |
| D6 | 탐색·정보 안내: D6A 화면 정보와 D6B 탐색하며 배우는 규칙을 하위 구분 |

정식 구조는 [v0.10 스키마](../../questions/roguelike_features_v010.schema.json), [특징 기록](../../questions/roguelike_10games_features_v010.json)에 있습니다. D4는 `growth_operations`·`unresolved_actions`·`configuration_context`, D5는 `challenge_units`·`reset_events`·`persistent_state`·`progression`으로 세부 사실을 보존합니다. 개별 근거·확인 상태·범위·미확인을 유지하며 모든 획득·유지·교체·상호작용이 이미 확인됐다고 가정하지 않습니다.

특징은 게임이 어떤 방식으로 진행되는지에 관한 객관 기록이고 선호는 사용자의 해당 요소에 대한 응답입니다. 태그는 유용한 분류 단서지만 구체적인 활동을 좋아하는 이유까지 대신하지 않습니다. 이 설계는 그 공백을 직접 질문하려는 선택이며 모든 태그 기반 추천보다 우수하다는 비교 결론은 아닙니다.
