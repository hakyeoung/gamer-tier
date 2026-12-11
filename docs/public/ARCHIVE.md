# 비공개 입력과 외부 보관 계약

공개 소스와 비공개 원본은 따로 관리합니다. 외부 아카이브는 원래 상대 경로, 크기, 원본·압축본 SHA256, 그룹과 복원 방법을 기록합니다. payload·상세 catalog·실제 사용자 자료·초기 Steam CSV는 Git에 포함하지 않습니다. 접근 권한은 별도입니다.

다음 `ARCHIVE_ROOT`, `EMPTY_WORKSPACE`는 제공받은 아카이브와 새 작업공간 경로로 바꿉니다.

```sh
python tools/repository-archive/archive.py --archive ARCHIVE_ROOT list
python tools/repository-archive/archive.py --archive ARCHIVE_ROOT verify
python tools/repository-archive/archive.py --archive ARCHIVE_ROOT restore --group steam-source-data --target EMPTY_WORKSPACE
```

Python 3.12 이상이 필요합니다. 동일 파일은 해시 확인 후 건너뛰고 다른 파일은 덮어쓰지 않습니다. 경로 이탈·symlink/junction·변조를 거부합니다. `create`와 `remove-verified`는 비공개 감사 자료가 필요한 소유자 관리 기능이며 공개 checkout 사용 절차가 아닙니다.

| 작업 | 별도 필요한 자료 |
| --- | --- |
| 공개 데모·smoke | 없음 |
| 정확한 175개 운영 파일 | 이미지 14개와 기존 private input 경로 계약 |
| 기존 925개 회귀 전체 | 역사 fixture, 승인 개발 입력, 추가 원본 소스 |
| 기존 22개 운영 검사 전체 | private 이미지, 이전 릴리스, 영상 검수 입력·보존 목록 |
| 초기 협업 필터 | `steam-source-data`, Python 버전·requirements와 환경 |
| B·예산 결과 재집계 | `experiment-budget-avoid-trial-2026-12-04`와 고정 입력 |
| 회상 질문 재집계 | `experiment-experience-value-trial-2026-12-03`와 고정 입력 |
| 비선호 질문 경로 | `experiment-avoid-core-audit-2026-12-04` |
| 영상 도입 판단 baseline | `experiment-video-implementation-2026-11-30` |
| 전체 영상·브라우저 증거 검수 | `media-review-evidence`, `browser-review-evidence` |

일부 보호 결과는 원래 위치에도 남아 있습니다. 보존 여부와 공개 권리는 별개입니다. 운영 패키지·tar·15개 참조 릴리스와 상세 보호 목록은 소유자의 로컬 자료이며 공개 checkout에 모두 포함하지 않습니다. 같은 디스크로 옮긴 것을 디스크 절약으로 계산하지 않습니다.

혼합 원본과 독립 검증 20게임은 복원해도 공개 허용되는 자료가 아닙니다. 이번 단계에서는 해당 영역을 열거나 개발 카탈로그와 대조하지 않았고 `holdout_overlap=not_checked`를 유지합니다.
