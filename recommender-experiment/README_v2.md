# Steam 추천 2차 실험: 긍정 리뷰와 시간순 평가

1차 실행기와 `results/` 산출물은 그대로 보존했다. 2차 코드는
`src/run_experiment_v2.py`, 결과는 `results_v2/`에 있다.

## 1차 코드 확인

`src/run_experiment.py`의 `prepare_interactions`는 `voted_up`으로 리뷰를
제외하지 않고 게임 리뷰의 사용자/App ID 쌍을 interaction으로 만든다.
중복 쌍의 `voted_up`은 집계하지만 이후 학습에서 사용하지 않는다. 따라서
부정 리뷰도 binary ALS, BPR, KNN의 positive interaction이며, 부정 리뷰의
`author_playtime_forever`도 ALS playtime confidence에 들어간다.
`encode_and_split`은 고정 seed로 사용자별 interaction 하나를 무작위로
숨긴다. 1차 로더는 timestamp를 읽지 않는다.

## 데이터와 평가 방법

소스는 `../experiment/data/reviews.csv`와 `applications.csv`다.
`voted_up == true`와 `applications.type == game`만 유지하고 중복 사용자/App
ID 쌍은 하나로 합쳤다. 긍정 리뷰 797,570개 중 게임 리뷰는 658,575개,
중복을 합친 게임 interaction은 658,569개였다. 사용자당 interaction의
중앙값과 75% 분위수가 모두 1이므로 협업 필터링을 위해 기존의 낮은 기준인
사용자·게임 각각 최소 5개를 유지했다. 이 조건을 반복 적용하면 사용자
2,354명, 게임 3,228개, interaction 35,324개가 남는다.

두 평가에서 사용자별 1개를 test로 숨겨 각각 train 32,970개, test 2,354개다.
Random은 1차와 같은 seed `20250923`으로 무작위 1개를 숨긴다. Temporal은
실제 리뷰 작성 시각인 `timestamp_created`(Unix 초, UTC)를 사용하여
가장 최근 긍정 리뷰 1개를 숨긴다. 시간이 같으면 App ID 순서로 결정한다.
긍정 게임 interaction에서 timestamp 결측 또는 파싱 오류는 0개였으므로
두 평가의 필터 후 사용자/게임 집합은 같다. 오류가 있다면 temporal 평가에서
해당 interaction만 제외한 다음 5-core 필터를 다시 적용한다.

모든 모델은 동일한 split을 사용한다. 이미 train에 있는 게임과 train에서
한 번도 관측되지 않은 게임은 추천 후보에서 제외한다. 추천 후보가 10개보다
적으면 train 인기순으로 채운다. Coverage의 분모는 train에 관측된 게임 수다.
Temporal train catalog는 3,220개이며, 숨긴 리뷰 중 49개는 어떤 사용자에게도
train으로 관측되지 않아 원천적으로 맞힐 수 없다.

설정은 1차와 동일하게 KNN K=20/50/100, ALS factors=64·regularization=0.01·
iterations=20, BPR factors=64·regularization=0.01·learning rate=0.01·
iterations=50을 사용했다. ALS playtime confidence는
`1 + alpha * log1p(author_playtime_forever_minutes)`이며 alpha는 1과 5다.
BPR 실행의 반복 가능성을 위해 모델 계산은 1개 스레드로 고정했다.

## Positive random hold-out 결과

| 모델 | Precision@10 | Recall@10 | NDCG@10 | Coverage |
|---|---:|---:|---:|---:|
| Popularity | 0.002719 | 0.027188 | 0.014955 | 0.013321 |
| User-KNN K=20 | 0.036109 | 0.361088 | **0.238270** | **0.827138** |
| User-KNN K=50 | 0.035641 | 0.356415 | 0.233381 | 0.692069 |
| User-KNN K=100 | 0.034707 | 0.347069 | 0.229690 | 0.647770 |
| ALS Binary | 0.028207 | 0.282073 | 0.176003 | 0.516419 |
| BPR Binary | 0.006032 | 0.060323 | 0.034291 | 0.098203 |
| ALS Playtime α=1 | 0.035769 | 0.357689 | 0.224202 | 0.655824 |
| ALS Playtime α=5 | **0.036958** | **0.369584** | 0.230989 | 0.803903 |

## Positive temporal hold-out 결과

| 모델 | Precision@10 | Recall@10 | NDCG@10 | Coverage |
|---|---:|---:|---:|---:|
| Popularity | 0.001572 | 0.015718 | 0.006405 | 0.012733 |
| User-KNN K=20 | 0.023280 | 0.232795 | 0.138226 | **0.816770** |
| User-KNN K=50 | **0.023917** | **0.239167** | **0.138983** | 0.688820 |
| User-KNN K=100 | 0.023492 | 0.234919 | 0.136566 | 0.644720 |
| ALS Binary | 0.017460 | 0.174596 | 0.097697 | 0.518944 |
| BPR Binary | 0.003823 | 0.038233 | 0.017128 | 0.106522 |
| ALS Playtime α=1 | 0.020901 | 0.209006 | 0.117748 | 0.650621 |
| ALS Playtime α=5 | 0.022897 | 0.228972 | 0.124962 | 0.797205 |

Precision@10은 사용자당 정답 하나인 이 평가에서 Recall@10/10이다.
CSV에는 각 모델의 학습 및 추천 생성 시간도 있다. KNN 세 K값은 한 번의
공통 계산에서 동시에 산출하여 동일한 생성 시간을 표기한다.

## 1차 결과와 해석

1차 NDCG 순위 1위는 KNN K=50이었다(Recall 0.243892, NDCG 0.158979).
긍정 리뷰만 쓰면 random 평가의 NDCG 1위는 KNN K=20으로 바뀌고,
Recall 1위는 ALS Playtime α=5가 된다. Temporal에서는 KNN K=50이
Recall과 NDCG 모두 1위다. 긍정 리뷰만 남겨 평가 사용자와 게임 집합도
바뀌었으므로 1차와 2차의 절대 점수 차이를 부정 리뷰 제거의 순수 효과로
해석할 수 없다. Random과 Temporal의 차이는 동일한 긍정 interaction 집합에서
hold-out 방식만 바꾼 결과다.

ALS에서는 1차 Binary의 NDCG 0.095456, Playtime α=5의 0.140149였다.
2차 random에서는 Binary 0.176003, Playtime α=5 0.230989;
temporal에서는 Binary 0.097697, Playtime α=5 0.124962다. 부정 리뷰를
제외해도 플레이 시간 가중치가 ALS 성능을 개선했다.

## Long-tail 분석

인기도는 **train에서 해당 게임과 interaction한 고유 사용자 수**다.
train 게임 인기도의 50% 분위수는 8명, 20% 분위수는 5명이다. 아래 비율은
전체 추천 슬롯 중 해당 분위수 이하인 게임의 비율이다. 동률이 있으므로
실제 catalog에서 해당 기준 이하인 게임 비중은 정확히 50% 또는 20%일
필요는 없다. 전체 16개 모델/split 조합은 `results_v2/long_tail_analysis.csv`에 있다.

| Split | 모델 | 평균 인기도 | 중앙 인기도 | 하위 50% 비율 | 하위 20% 비율 |
|---|---|---:|---:|---:|---:|
| Random | KNN K=20 | 22.34 | 14 | 24.95% | 8.31% |
| Random | KNN K=50 | 25.68 | 17 | 17.27% | 5.64% |
| Random | ALS Playtime α=5 | 19.04 | 12 | 27.97% | 8.07% |
| Temporal | KNN K=20 | 22.02 | 14 | 24.62% | 8.40% |
| Temporal | KNN K=50 | 25.32 | 17 | 16.93% | 5.48% |
| Temporal | ALS Playtime α=5 | 19.20 | 12 | 26.59% | 6.95% |
| Temporal | Popularity | 85.15 | 86 | 0% | 0% |

Random에서는 KNN K=20이 K=50보다 Recall과 NDCG도 약간 높고 Coverage도
13.5%p 높아, 정확도와 발견성의 충돌이 없다. Temporal에서는 K=50이
Recall 0.64%p, NDCG 0.00076 높지만 K=20의 Coverage는 12.8%p 높고
하위 50% 추천 비율은 7.7%p 높다. 즉 시간순 평가에서 작은 정확도 차이와
뚜렷한 catalog 폭 차이가 확인된다. BPR은 하위 인기도 게임 비율이 높게
나오는 경우가 있지만 Recall과 Coverage가 낮아 발견성 후보로 단정할 수 없다.

추가 점검에서 기존 KNN 구현의 0점 추천 슬롯은 random K=20/K=50에서
각각 351/193개, temporal에서는 428/244개였다(전체 23,540개 슬롯의
1.49%/0.82% 및 1.82%/1.04%). Temporal에서 0점 추천에만 나타난 고유
게임은 각각 6개와 8개였다. 따라서 K=20의 큰 Coverage 우위가 0점
후보만으로 만들어진 것은 아니다. 다만 이 슬롯은 인기순 fallback 같은
운영 정책으로 대체하는 후속 검증이 유용하다.

## 실행과 catalog overlap

프로젝트 루트에서 Python 3.12 가상환경을 준비한 뒤 실행한다.

```powershell
py -3.12 -m venv recommender-experiment/.venv
recommender-experiment/.venv/Scripts/python -m pip install -r recommender-experiment/requirements.txt
recommender-experiment/.venv/Scripts/python recommender-experiment/src/run_experiment_v2.py
```

실제 계정에서 받은 CSV는 `appid,playtime_forever` 헤더를 가진다.

```powershell
recommender-experiment/.venv/Scripts/python recommender-experiment/src/check_catalog_overlap.py my_steam_games.csv
```

기본 비교 대상은 2차 temporal train catalog다. Random 기준으로 보려면
`--catalog recommender-experiment/results_v2/catalog_positive_random.csv`를 준다.
중복 App ID는 한 게임으로 계산하고, unknown App ID는 모두 출력한다.
이 검사는 overlap만 계산하며 신규 사용자 추천은 수행하지 않는다.
KNN은 알려진 App ID로 사용자 벡터를 만들어 기존 사용자와 유사도를
계산할 수 있다. ALS는 고정된 item factor에서 새 사용자 factor를 추정하는
fold-in 경로가 있다. BPR은 이 라이브러리에서 신규 사용자 factor를 직접
추론하는 표준 경로가 없어 별도 학습이나 fallback이 필요하다.

## 해석상 한계

- 리뷰 작성 게임만 관측되며 보유 게임 전체는 아니다. 5-core 필터 후 사용자는
  특히 리뷰 활동이 많은 집단이다.
- 게임당 원본 리뷰 최대치가 정확히 100이라 앱별 리뷰가 제한 또는 샘플링된
  가능성이 있다. 인기 분포와 long-tail 수치가 실제 Steam 전체와 다를 수 있다.
- Temporal split은 **사용자별** 시간순이다. 다른 사용자의 미래 리뷰까지
  전역적으로 차단하지는 않으므로 실제 시점별 배포 평가보다 낙관적일 수 있다.
- `author_playtime_forever`는 리뷰 시점이 아닌 데이터 수집 시점의 누적
  플레이 시간일 수 있다. Temporal ALS의 플레이 시간 지표에는 미래 정보가
  섞일 가능성이 있으므로, 후속 검증에서는 `author_playtime_at_review`의
  품질과 사용 가능성을 조사해야 한다.
- 후보 수가 작은 사용자에게 인기순 fallback을 쓰며, 신규 사용자의 게임 목록
  과거 시점 가용성은 이 실험에서 검증하지 않았다.

이번 결과는 정확도, Coverage, long-tail 추천, 신규 사용자 적용성을 서로
나누어 보여준다. 서비스의 최종 알고리즘은 아직 선택하지 않았다.
