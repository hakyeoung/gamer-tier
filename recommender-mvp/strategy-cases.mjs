import { readFileSync } from 'node:fs';

// Explanation only: no answers, preferences, recommendation policy or Session imports.
function gameCases(game, data) {
  const cases = data.cases.filter(record => record.appid === game.appid);
  const refs = new Set();
  for (const record of cases) {
    for (const fact of Object.values(record)) {
      for (const id of fact?.evidence_refs ?? []) refs.add(id);
    }
    for (const id of record.boundary_evidence_refs ?? []) refs.add(id);
  }
  return structuredClone({
    appid: game.appid, name: game.name,
    status: cases.length ? 'scoped_cases_available' : 'insufficient_case_information',
    cases,
    sources: data.sources.filter(source => refs.has(source.id)),
    limits: '사례의 기록 여부·개수는 전략의 존재·다양성·게임 우열을 판단하는 기준이 아닙니다.',
  });
}

export function withStrategyCases(comparison) {
  // Load only for an explicit case comparison; default CLI/evaluations do not read it.
  const data = JSON.parse(readFileSync(new URL('./strategy-cases.json', import.meta.url), 'utf8'));
  return {
    ...comparison,
    strategy_cases: {
      schema_version: data.schema_version,
      purpose: data.purpose,
      recommendation_use: data.recommendation_use,
      based_on: structuredClone(data.based_on),
      left: gameCases(comparison.left, data),
      right: gameCases(comparison.right, data),
    },
  };
}
