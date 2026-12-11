"""File-based browser editor for existing human review files. No server/network."""
from __future__ import annotations

import json
import shutil
from pathlib import Path

from .common import ROOT, digest, read_json
from .evaluate import read_csv

CHECK_LABELS = {
    "official_documents_only": "공식 문서에 명시된 사실만 분석합니다.",
    "historical_scope_only": "공식 확장도 같은 게임으로 봅니다. 확인된 삭제·대체는 최신 근거를 우선하고, 베타·출시 전 불확실성은 유지합니다. 정확한 버전 unknown만으로 제외하지 않습니다.",
    "no_memory_completion": "기존 지식으로 문서 밖 사실을 보충하지 않습니다.",
    "model_schema_and_limits_checked": "위에 표시된 동결 모델·reasoning·스키마·출력 상한과 dry-run 확인 절차를 검토했습니다.",
    "one_call_per_arm": "DIRECT와 RETRIEVAL을 각각 최대 1회, 별도 명령으로 실행합니다.",
    "approve_prepared_inputs": "무관한 검색 결과도 보존한 현재 입력과 실행 조건의 검수를 완료했습니다.",
}


def render_editor(packet: Path, checks: list[str]) -> tuple[str, str]:
    """Embed a current CSV snapshot: file:// needs no fetch or filesystem grants."""
    rows = read_csv(packet / "paragraph_review.csv")
    if not rows:
        raise ValueError("Review CSV is empty")
    meta = read_json(packet / "review_manifest.json")
    data = {
        "packet_id": digest(json.dumps(meta["plan_files"], sort_keys=True)),
        "columns": list(rows[0]), "rows": rows,
        "confirmation": read_json(packet / "execution_confirmation.json"),
        "checks": {key: CHECK_LABELS[key] for key in checks},
    }
    # Sources/notes can contain </script>. Never allow data to become markup.
    encoded = json.dumps(data, ensure_ascii=False).replace("&", "\\u0026").replace("<", "\\u003c").replace(">", "\\u003e")
    shutil.copyfile(ROOT / "game_features/assets/review_ui.js", packet / "review_ui.js")
    toolbar = """<section id="review-tools">
<h2>브라우저에서 사람 검수</h2>
<p>각 문단에서 직접 판단한 뒤 <b>검수 기록</b>을 누르세요. 에이전트 의견은 자동 적용되지 않습니다.
관련성 no와 입력 반려는 다릅니다. 무관한 검색 문단도 그대로 비교하려면 입력 승인을 yes로 기록할 수 있습니다.</p>
<label>공통 검수자 <input id="common-reviewer" type="text" placeholder="각 문단에 사용할 이름 또는 식별자" autocomplete="off"></label>
<p id="review-progress" role="status" aria-live="polite">검수 도구 준비 중…</p>
<progress id="review-progress-bar" value="0" max="16"></progress>
<div class="review-actions">
<button id="download-csv" type="button">문단 CSV 내려받기</button>
<button id="download-confirmation" type="button">실행 조건 JSON 내려받기</button>
<button id="download-backup" type="button">이어하기용 묶음 저장</button>
<label>결과 불러오기 <input id="import-review" type="file" accept=".csv,.json" multiple></label>
</div>
<p>CSV·실행 조건 JSON 또는 이어하기용 묶음을 불러올 수 있습니다. 다른 문단과 메타데이터도 보존합니다.
브라우저는 원본 파일을 직접 덮어쓰지 않습니다. 다운로드 후 두 파일을 이 HTML과 같은 폴더로 복사해야 최종화 명령에 반영됩니다.</p>
<p id="review-message" role="status" aria-live="polite">HTML을 생성할 때의 CSV 상태입니다. 최신 저장 파일이 있으면 불러오세요. 변경 후 반드시 내려받으세요.</p>
<noscript>JavaScript를 허용해야 브라우저 검수를 사용할 수 있습니다. 기존 CSV/JSON 검수 절차도 계속 사용할 수 있습니다.</noscript>
</section>"""
    footer = f"""<section id="execution-editor"><h2>실행 조건 사람 확인</h2>
<p>문단 입력 승인과 아래 조건을 직접 확인한 뒤 기록하세요. 여기서는 API를 호출하거나 실행하지 않습니다.</p>
<div id="execution-fields"></div></section>
<script id="review-data" type="application/json">{encoded}</script>
<script defer src="review_ui.js"></script>"""
    return toolbar, footer
