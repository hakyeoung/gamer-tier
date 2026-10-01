# 실제 사용자 coverage를 위한 필터 정책 비교

`src/run_filter_experiment.py`는 2차 실험의 긍정 게임 리뷰와 중복 제거 로직을
재사용하고 다음 다섯 정책을 비교한다.

| 정책 이름 | 규칙 |
|---|---|
| `iterative_5core` | 사용자 5개·게임 5개 이상을 안정될 때까지 반복 |
| `user_ge5` | 사용자 5개 이상, 게임 제한 없음 |
| `user_ge3` | 사용자 3개 이상, 게임 제한 없음 |
| `user_ge2` | 사용자 2개 이상, 게임 제한 없음 |
| `user_ge5_game_ge2_onepass` | 사용자 5개 이상 1회, 이어서 게임 2개 이상 1회 |

## 재실행

프로젝트 루트에서 실행한다. 기존 `results_real_user/known_games.csv`와
`unknown_games.csv`를 읽으므로 Steam API를 다시 호출하지 않는다.

```powershell
recommender-experiment/.venv/Scripts/python.exe recommender-experiment/src/run_filter_experiment.py
```

기본값은 정책별 모든 평가 가능한 사용자에 대해 시간순 leave-one-out을
수행한다. 빠른 개발 검사는 `--max-eval-users N`으로 고정 seed 표본을 사용할
수 있지만, 최종 결과는 제한 없이 생성했다. 사용자 수가 정책마다 다르므로
전체 Recall/NDCG 차이에는 정책 효과와 평가 사용자 집단 차이가 함께 있다.

필터는 긍정 interaction 전체에 먼저 적용한다. 마지막 리뷰 시각의 게임을
평가 가능한 사용자마다 하나씩 test로 분리하고 나머지를 offline train에
둔다. 필터 후 interaction이 한 개인 사용자는 test를 만들지 않고 train에
남긴다. 실제 사용자용 production catalog는 hold-out 없이 해당 정책의
모든 interaction으로 만든다.

Offline KNN은 기존 2차 실험의 cosine k=20 순위, train catalog 검사,
인기순 부족 슬롯 보충을 재현한다. 실제 사용자 추천은 긍정 점수가 있는
이웃 게임만 제시하고 이미 보유한 게임을 제외한다. 따라서 실제 Top 20은
후보가 부족하면 20개보다 적다. 실제 이웃은 공통 게임 2개 이상 규칙으로
걸러내지 않고, 공통 게임 수를 진단 지표로만 기록한다.

`filter_policy_comparison.csv`가 핵심 표다. `offline_metrics.csv`는 전체
평가 사용자 기준과 test item이 train에 있는 사용자만의 조건부 지표를
분리한다. 전체 Recall/NDCG에는 원천적으로 추천 불가능한 test item도
miss로 포함한다. `real_user_overlap.csv`와 정책별 추천·이웃 CSV는
실제 계정 결과를 담는다. `top20_overlap.csv`, `sample_recommendations/`,
`summary.txt`, `experiment_metadata.json`도 함께 생성된다.

Coverage는 추천된 서로 다른 게임 수를 **해당 정책의 offline train catalog
게임 수**로 나눈 값이다. 인기도는 긍정 interaction이 있는 train 사용자 수다.
하위 50%·20% 분위수 기준은 정책별 train catalog에서 계산하므로 정책 간
비율과 절대 인기도를 함께 읽어야 한다. 기존 결과 폴더 세 곳은 수정하지 않는다.
