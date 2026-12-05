# 현재 운영 버전의 보존과 빌드

현재 기준은 `20261204-reviewed-video-hls-v2`다. 개발용 30게임의 `development-thirty-enriched-v1`, `supported-first-b/1`, 기본 12문항과 선택적 16·20문항, 26게임의 공식 영상 27개와 질문 연결 37개를 보존한다. 새 운영 빌드는 기존 기본 소스와 배포 overlay를 해시로 고정해 175개 런타임 파일을 조립한다.

기존 CLI와 `build:recommend:web`의 의미는 유지한다. 이 명령들은 현재 운영 빌드를 대신하지 않는다. 운영 서비스에 배포하는 작업은 포함하지 않는다.

## 운영 소스와 보존 구조

```text
recommender-mvp/operating-releases/
  build.mjs                         명시적인 build restore verify 진입점
  lib.mjs                           조립 무결성 및 결정론적 tar 생성
  preview.mjs                       loopback 전용 synthetic 웹 실행
  validate.mjs                      두 깨끗한 작업공간과 회귀 검증
  safety-guard.mjs                   테스트의 외부 통신 및 원본 쓰기 차단
  tests/                            실패 조건 HTTP 세션 영상 고정 입력 검사
  20261204-reviewed-video-hls-v2/
    assembly.json                   175개 출력 및 158개 고정 소스 입력
    reference-release.json          기존 RELEASE.json의 정확한 바이트
    release.lock.json               조립 문서와 참조 문서의 해시
    nonbase-provenance.json         기본 소스와 다른 13개 파일의 계보
    assets.json                    별도 공급할 14개 이미지와 공개 검토 상태
    snapshot/sha256/                공개 권리 검토 이미지 제외 160개 고유 blob

local/operating-private-inputs/20261204-reviewed-video-hls-v2/
  PRIVATE-INPUTS.json               비공개 입력 목록
  recommender-mvp/web/dist/...      썸네일 13개와 가린 안내 PNG 1개
```

snapshot은 수정하지 않는 보존본이다. 파일의 출력 경로는 `assembly.json`의 `entries`에 있고, blob 이름은 해당 파일의 SHA256이다. 복원은 매번 해시를 검사한다. 소스 빌드는 snapshot을 읽지 않으며, 현재 `local/pickle-user-test-*` 패키지를 입력으로 사용하지 않는다. 원래 패키지와 tar는 기준 대조와 복구 근거로 보존한다.

`bootstrap-preservation.py`는 최초 기준을 캡처한 기록이다. 기존 릴리스 정의가 있으면 실패한다. 일반 빌드에 사용하지 않는다. 소스 변경으로 해시가 달라지면 빌드가 실패하며, 기존 정의를 갱신해 과거 버전을 바꾸지 않는다. 새 운영 버전은 별도 릴리스 정의로 관리해야 한다.

## 기본 소스와 overlay

조립 순서는 기본 고정 카탈로그와 웹 소스, 동의 사용자 테스트, Steam 안내, B 및 선택형 예산, 검수 영상 확장, 같은 버전 HLS 오디오 보완이다. 실제 조립은 그 순서를 통해 선택된 최종 원본을 파일별로 명시하여 수행한다. 이전 빌드 스크립트나 실험 runner를 연쇄 실행하지 않는다.

기본 위치와 162개가 동일하다. 다른 13개는 다음과 같이 관리한다. 정확한 원본 해시는 `nonbase-provenance.json`과 `assembly.json`에 있다.

| 운영 파일 | 원본 또는 생성 규칙 |
| --- | --- |
| `web/config.mjs` | `staged-budget-deployment-2026-12-04/overrides/config.mjs` |
| `web/service.mjs` | 같은 overlay의 `service.mjs` |
| `web/user-study.mjs` | 같은 overlay의 `user-study.mjs` |
| `web/study-export.mjs` | 같은 overlay의 `study-export.mjs` |
| `web/dist/app.js` | 같은 overlay의 `app.js` |
| `web/question-media.mjs` | `video-expansion-2026-12-04/overrides/question-media.mjs` |
| `web/question-media-v1.json` | 같은 overlay의 검수 registry |
| `web/official-steam-playback.mjs` | 같은 overlay의 공식 재생 URL 검사 |
| `web/server.mjs` | 같은 overlay의 server에 full HLS 정적 제공 경로 1개 추가 |
| `web/dist/segment-player.mjs` | 같은 overlay의 player에서 light 모듈 import를 full 모듈로 1회 치환 |
| `web/dist/vendor/hls.light-1.7.3.mjs` | 고정된 공식 tgz의 `package/dist/hls.light.mjs` |
| `web/dist/vendor/hls-1.7.3.mjs` | 같은 tgz의 `package/dist/hls.mjs` |
| `web/dist/vendor/hls.js-LICENSE` | 같은 tgz의 `package/LICENSE` |

두 문자열 변환은 원본 해시와 문맥 출현 횟수까지 검사한다. 원본 파일에는 적용하지 않는다. hls.js 1.7.3은 SHA256과 기록된 npm SHA512 integrity를 모두 확인한 뒤 세 멤버를 메모리에서 읽는다. 임의 archive 파일을 디스크에 풀거나 설치 스크립트를 실행하지 않는다. 버전, light/full 모듈, Apache 2.0 LICENSE와 기존 지연 로딩을 유지한다.

역사적 생성 코드는 `video-hls-deployment-2026-12-04/prepare-audio-fix.mjs`와 `prepare-correction-release.mjs`다. 기존 full 모듈 추출본은 같은 폴더의 `full-hls/package/dist/hls.mjs`에 있고, 이전 light 모듈과 LICENSE는 `video-expansion-2026-12-04/overrides/public/vendor/`에 있다. 이 원본도 이동하지 않는다. 새 source 빌더는 이력용 local 복제본을 거치는 대신 고정 tgz에서 같은 세 파일을 조립한다.

## 운영 데이터

`feature-data-enrichment-2026-12-03/release-index.json`에서 시작하는 89개 pinned JSON 참조를 재귀 검증한다. 개발 카탈로그, 특징, 질문, 매핑, 이전 세션 복원용 데이터 릴리스가 포함된다. 데이터 인덱스 자체와 질문·특징 스키마도 175개 출력 및 입력 해시에 포함된다.

경로가 실험 디렉터리에 있어도 운영 필수 데이터다. builder는 승인된 명시 경로만 읽고 새 참조나 다른 해시를 거부한다. 특징·문항·매핑·차단·미확인 상태를 변경하지 않는다. 독립 검증 20개와 혼합 원본은 빌드 입력에 없으며 `holdout_overlap=not_checked`를 유지한다.

## 운영 빌드와 무결성 확인

보존 검증은 Node.js 24.11.1에서 수행했다. 회귀 실행기의 Node 테스트 옵션을 포함해 Node.js 24 환경을 사용한다. 추가 npm 패키지 설치는 필요 없다. 모든 명령은 프로젝트 루트에서 실행한다. Windows PowerShell에서는 `npm.cmd`를 사용한다.

```powershell
npm.cmd run build:recommend:production -- --output local/operating-build-example-v2 --private-inputs local/operating-private-inputs/20261204-reviewed-video-hls-v2 --start-check --tar local/operating-build-example-v2.tar.gz
npm.cmd run verify:recommend:production -- --output local/operating-build-example-v2 --start-check
```

출력 디렉터리와 tar 경로는 새 경로여야 한다. 이미 존재하면 교체하지 않고 실패한다. builder는 모든 입력과 변환 결과를 확인한 다음 출력 디렉터리를 만든다. 결과는 175개 런타임 파일과 정확한 기존 `RELEASE.json` 하나다. 누락, 추가 파일, 심볼릭 링크, 변한 해시를 거부한다.

`--start-check`는 production 정적 자산과 30게임 데이터의 시작 전 검사만 수행한다. 새 임시 synthetic 데이터 경로를 쓰고, 포트를 열거나 세션을 만들거나 보관 기한 정리를 실행하지 않는다. 실제 환경 파일은 읽지 않는다.

선택한 tar는 파일 순서, mtime, uid/gid, 권한과 gzip 설정을 고정한다. 기존 tar의 SHA256은 `b7dcc9d5c763190fbceeda920e7c8b18ae20faebbed205b30ffddb523bf7bca1`이다. 새 tar는 포장 메타데이터가 달라 다른 해시가 나올 수 있다. 원래 `RELEASE.json`과 175개 파일의 바이트 동일성을 우선 판정한다. 같은 Node/zlib 환경의 새 tar는 결정론 검사를 수행한다.

## snapshot 복원

```powershell
npm.cmd run restore:recommend:production -- --output local/operating-snapshot-example-v2 --private-inputs local/operating-private-inputs/20261204-reviewed-video-hls-v2 --start-check
```

이 명령은 snapshot blob과 별도 이미지 입력에서 복원한다. 기존 기본 소스와 overlay가 없어도 동작한다. 소스 기반 조립의 재현 성공과 구별한다. `build_mode`, `snapshot_used`, `source_input_files`가 검증 출력에 기록된다.

## 별도 이미지 입력과 공개 범위

게임 썸네일 13개는 재배포 권리를 확인하지 않았다. 가린 Steam 안내 PNG는 사용자 제공 이미지를 편집한 파생 자산으로, 개인정보 가림 검증과 공개 재배포 승인은 별도다. 14개 모두 이번 단계에서 공개 승인으로 간주하지 않고 snapshot에서 제외했다. 빌드에는 `--private-inputs`를 통해 명시적으로 공급해야 한다. 현재 원본 위치와 각 해시는 `assets.json`에 있다.

기존 원본 이미지는 이동·수정하지 않았다. 새 입력 묶음은 Git에서 제외되는 `local/`에 있다. 원본 `web/public`의 이미지도 향후 공개 allowlist에서 별도로 검토해야 한다. 현재 저장소의 ignore 규칙이 이 권리 검토를 대신하지 않는다.

따라서 **공개용 소스만으로 동일한 화면 자산을 포함한 175개 전체를 생성할 수 있다고 주장하지 않는다.** 이미지 입력이 없으면 대체 이미지로 바꾸지 않고 실패한다. 이 묶음에 실제 사용자 세션·피드백·API 키·SSH 키는 포함하지 않았다. 외부 영상 원본은 입력에 없고, registry의 기존 MP4/HLS 연결을 사용한다.

## 로컬 실행과 Steam mock

최종 패키지는 `dist`를 제공하는 운영 구조다. 기본 개발 서버 명령으로 실행하면 기본 소스와 다른 동작을 할 수 있다. 별도 preview 진입점은 조립 결과의 `dist`와 30게임 릴리스를 사용하고 loopback에만 바인딩한다.

```powershell
node recommender-mvp/operating-releases/preview.mjs --release local/operating-build-example-v2 --data-root local/operating-preview-example-v2 --port 3310 --steam mock
```

`http://127.0.0.1:3310`을 연다. 데이터 경로는 새 경로여야 하며, 기존 저장소를 읽거나 덮어쓰지 않는다. 기본 수동 입력만 보려면 `--steam disabled`를 사용한다. mock에서는 `https://steamcommunity.com/id/synthetic_preservation` 같은 예시 형식으로 준비·조회·수동 선택을 확인할 수 있다. 조회 결과는 고정 합성 데이터이며 실제 계정 조회를 하지 않는다. 종료는 Ctrl+C다.

preview는 실제 `.env`를 읽지 않고 API 키를 요구하지 않는다. 익명 평가와 피드백 저장도 synthetic 경로에만 기록한다. 원래 production 시작 전 검사는 `verify --start-check`로 따로 수행한다.

실제 운영 main의 기존 설정은 `NODE_ENV=production`, `WEB_USER_TEST=1`, `WEB_DEFAULT_RELEASE=development-thirty-enriched-v1`, `WEB_ANALYTICS_ENV=production`, `WEB_SECURE_COOKIE=1`, HTTPS `WEB_ORIGIN`, 코드 바깥의 절대 `WEB_DATA_ROOT`를 사용한다. 이번 단계에서는 운영 값이나 키를 수집·복사·변경하지 않는다. preview에 이 환경 파일을 연결하지 않는다.

## 깨끗한 환경과 회귀 검증

```powershell
npm.cmd run test:recommend:production
```

새 `local/operating-preservation-20261205-*` 작업공간을 만든다. source 작업공간에는 158개 선언 소스, 최소 npm 진입점과 릴리스 정의만 넣고 `local`과 snapshot을 넣지 않는다. snapshot 작업공간에는 snapshot과 정의만 넣고 엔진 원본을 넣지 않는다. 이미지 묶음은 두 작업공간 밖의 별도 명시 입력이다. 각 환경의 npm 명령으로 생성한 결과를 기준 패키지와 대조한다.

검증은 175개 출력과 89개 pin, metadata, 실제 시작 전 검사, 실패 조건, synthetic HTTP, 기존 예산·세션·영상 호환성 assertions, Steam mock 및 수동 입력, JSON/CSV 내보내기, 기존 회귀 파일 목록을 포함한다. 기존 wrapper가 옛 보고서를 덮어쓰는 대신 같은 테스트 파일을 새 출력 경로로 실행한다.

기존 64개 고정 합성 입력은 선호를 바꾸지 않고 재사용한다. B12/B16/B20의 독립 192경로에서 질문·응답·판정 변화·최종 raw 지문을 과거 기록과 비교하고, 순차 연장 192체크포인트의 질문·응답과 K1 S* 45→57→70도 확인한다. 새로운 정책 비교 실험은 아니다. 실제 재실행 결과와 과거 영상 디코딩 증거의 구분은 단계 완료 보고서에 기록한다.

원본 쓰기와 외부 fetch를 막는 테스트 전용 guard를 사용한다. Steam 실제 키와 Web 환경은 자식 프로세스에서 제거한다. 기존 회귀의 개발용 fixture와 승인 개발 입력 이외의 mixed/holdout 영역, production 사용자 기록을 차단한다. 테스트의 새 임시 파일만 생성·정리할 수 있다.

## 기존 배포와 복구 문서

- [현재 영상 배포 및 복구](../video-hls-deployment-2026-12-04/REPORT.md)
- [HLS 오디오 보완과 v2 계보](../video-hls-deployment-2026-12-04/AUDIO-CORRECTION.md)
- [v2 설치 스크립트](../video-hls-deployment-2026-12-04/audio-correction/install.sh)
- [v2 코드 롤백](../video-hls-deployment-2026-12-04/audio-correction/rollback.sh)
- [B 정책과 선택형 예산 배포](../staged-budget-deployment-2026-12-04/REPORT.md)
- [사용자 테스트 운영 계약](../user-test-deployment-2026-12-03/OPERATIONS.md)
- [이전 저장소 조사](../../docs/repository-audit-2026-12-05/report.html)

기존 설치 스크립트는 특정 이전 버전과 미사용 경로를 전제로 한다. 이 문서의 빌드 성공은 설치 재실행이나 운영 전환 승인이 아니다. 코드 롤백과 실제 사용자 데이터의 백업 복원도 다른 작업이다.

## 다음 정리 단계의 제한

`assembly.json`, 89개 데이터 pin, 158개 소스 입력, hls tgz와 LICENSE, 14개 별도 이미지, snapshot과 정의를 먼저 보호한다. 테스트·실험의 추가 의존성과 유지할 릴리스는 `protected-files.json` 및 단계 완료 보고서에서 확인한다. 같은 해시라도 현재 경로를 읽는 코드나 승인·롤백 이력에 필요할 수 있다.

권리 미확인 이미지, 기존 사용자·계정 데이터와 혼합 데이터는 공개 검토가 필요하다. 자료의 공개 가능 여부, 운영 필수성, 실험 재현 필요성을 별도로 판단한다. 대형 결과·가상환경·이전 릴리스·Git 내부 참조를 이번 단계에서 정리하지 않는다.
