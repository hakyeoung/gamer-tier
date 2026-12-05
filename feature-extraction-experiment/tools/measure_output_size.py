"""Synthetic serialization footprint only: no game facts, model calls or accuracy claims."""
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from game_features.common import token_count, write_json
from game_features.schema import SCHEMA_VERSION, OUTPUT_SCHEMA
import jsonschema

parser = argparse.ArgumentParser()
parser.add_argument("--output", type=Path, required=True)
args = parser.parse_args()
fixture = {"schema_version": SCHEMA_VERSION, "game_id": 999, "records": [], "unanswered": [], "hypotheses": []}
for i in range(5):
    fixture["records"].append({
        "record_id": f"r{i}", "record_type": "group_rule" if i < 2 else "example",
        "group": "synthetic_effect_group", "entities": ["synthetic effect"],
        "parent_rule_id": None if i < 2 else "r0", "scope": "synthetic test v1 only",
        "facts": [
            {"field": "ownership_transition", "status": "confirmed", "value": "retain",
             "conditions": "새 효과를 획득했을 때 이 효과군에만 적용",
             "evidence": [{"paragraph_id": "synthetic:p0000", "quote": "New passive effects retain existing effects when acquired."}],
             "reason": "원문이 해당 범위의 유지 규칙을 설명함."},
            {"field": "application_requirements", "status": "confirmed", "value": "테스트 효과를 보유한 동안만 적용",
             "conditions": "synthetic test v1",
             "evidence": [{"paragraph_id": "synthetic:p0000", "quote": "The bonus applies while the synthetic effect is owned."}],
             "reason": "가상 문서에 명시된 적용 조건."},
        ]})
for field in ["duplicate_policy", "order_dependence", "interaction_frequency_in_play"]:
    fixture["unanswered"].append({"field": field, "reason": "가상 문서에 근거 없음."})
jsonschema.validate(fixture, OUTPUT_SCHEMA)
tokens, method = token_count(json.dumps(fixture, ensure_ascii=False), "gpt-4.1-mini")
result = {"synthetic_size_check_only": True, "records": 5, "facts": 10, "tokens": tokens,
          "method": method, "does_not_prove_actual_response_will_fit": True}
write_json(args.output, result)
print(json.dumps(result))
