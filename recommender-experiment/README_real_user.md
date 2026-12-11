# 실제 Steam 계정 User-KNN 검사

2차 실험의 positive review, 게임 타입, 사용자·게임 중복 제거, 반복 5-core 필터를 재구성한다. 시간순 hold-out의 train 행렬을 사용하므로 catalog overlap과 추천 후보는 모두 train에서 한 번 이상 관측된 게임을 기준으로 한다. 기존 `results/`와 `results_v2/`는 읽기만 한다.

## 실행

프로젝트 루트에서 다음 중 하나를 실행한다.

```powershell
$env:STEAM_ID = "본인의_17자리_SteamID64"
recommender-experiment/.venv/Scripts/python.exe recommender-experiment/src/run_real_user.py
```

`STEAM_API_KEY`는 환경변수 또는 루트 `.env`에서 읽는다. `STEAM_ID`도 루트 `.env`에 설정할 수 있다. 키를 코드나 명령 인자에 넣지 않는다. Steam의 게임 세부 정보가 비공개라면 보유 목록을 읽을 수 없으며 스크립트가 그 이유를 출력한다. 이미 플레이한 무료 게임도 포함하도록 요청한다.

CSV를 사용할 때는 다음처럼 실행한다. 이 경우 API 키와 SteamID는 필요 없다.

```powershell
recommender-experiment/.venv/Scripts/python.exe recommender-experiment/src/run_real_user.py --owned-csv my_steam_games.csv
```

CSV 헤더는 `appid,playtime_forever`이고 플레이 시간 단위는 분이다. 선택적으로 `--wishlist-csv my_wishlist.csv`를 주면 `appid` 단일 열로 Top 10/Top 20 관심 신호를 확인한다. 찜 목록 적중은 추천 정확도가 아니다. `--output`으로 새 결과 디렉터리를 지정할 수 있다. 기본 경로는 `results_real_user/`다. 큰 원본 리뷰 CSV를 매번 읽으므로 실행 시간이 걸린다.

## 산출물과 해석

- `catalog_overlap.json`: 소유/플레이 게임의 train catalog 포함 수와 비율
- `known_games.csv`, `unknown_games.csv`: 보유 게임과 이름, 플레이 시간
- `recommendations_knn20.csv`, `recommendations_knn50.csv`: 각 Top 20, 코사인 유사도 가중 점수, 추천한 이웃 수, train 사용자 인기도
- `similar_users_knn20.txt`: 유사 사용자 상위 10명과 공통 게임
- `comparison.json`, `summary.txt`: 두 목록 겹침, 평균/중앙 인기도, long-tail 비율 및 요약
- `wishlist_comparison.csv`: 찜 목록 입력이 있을 때만 생성

Profile은 `playtime_forever > 0`이며 train catalog에 있는 App ID만 이진값 1로 넣는다. 이미 소유한 게임은 플레이 여부와 관계없이 추천에서 제외한다. 유사도가 양수인 이웃이 없거나 후보가 부족하면 점수 0의 게임으로 임의로 채우지 않아 추천 개수가 20개보다 적을 수 있다.

인기도는 train에서 게임과 positive interaction한 사용자 수다. 하위 50%와 20% 기준은 2차 실험과 동일하게 train catalog 인기도 분포의 분위수이며, 동률 때문에 기준 이하 게임 비율이 정확히 50%/20%는 아닐 수 있다. 이 실험은 신규 서비스 사용자에게 기존 Steam 기록을 적용할 수 있는지 검사하며, 결과의 취향 적합성은 게임 이름과 실제 사용자 판단으로 확인해야 한다.
