// Presentation only: consume one existing decision report and an explicit visible set.
// No loaders, scoring, status changes, preference inference or catalog admission.
const statuses = new Set(['supported', 'caution', 'insufficient', 'conflict']);
const requireValue = (ok, message) => { if (!ok) throw new Error(message); };

export function buildRecommendationList(report, { visibleAppids, initialLimit = 5, isolated = false } = {}) {
  requireValue(Array.isArray(report?.games), 'Existing recommendation games required');
  requireValue(Array.isArray(visibleAppids) && new Set(visibleAppids).size === visibleAppids.length &&
    visibleAppids.every(id => Number.isSafeInteger(id) && id > 0), 'Explicit unique visibleAppids required');
  requireValue(Number.isInteger(initialLimit) && initialLimit >= 3 && initialLimit <= 5, 'Initial display limit must be 3 to 5');
  const ids = new Set();
  for (const game of report.games) {
    requireValue(Number.isSafeInteger(game.appid) && !ids.has(game.appid) && statuses.has(game.status),
      'Duplicate game or unsupported recommendation status');
    ids.add(game.appid);
  }
  requireValue(visibleAppids.every(id => ids.has(id)), 'Visible game missing from recommendation report');
  const visible = new Set(visibleAppids);
  const games = structuredClone(report.games.filter(game => visible.has(game.appid)));
  const supported = games.filter(game => game.status === 'supported');
  return { schema_version: 'multiple-recommendation-view/1', order: 'existing_input_order',
    ranking: 'not_performed', isolated, catalog_admission_changed: false,
    initial_limit: initialLimit, visible_appids: games.map(game => game.appid),
    main: supported.slice(0, initialLimit), more_supported: supported.slice(initialLimit),
    conditional: games.filter(game => game.status === 'caution'),
    needs_review: games.filter(game => game.status === 'insufficient'),
    excluded: games.filter(game => game.status === 'conflict') };
}

const title = game => `${game.name} (Steam App ID ${game.appid})`;
const details = game => `details ${game.appid}`;
const evidenceText = row => {
  const state = row.source_status ? `; 근거 ${row.source_status}` : '';
  const dimensions = (row.feature_dimensions ?? []).map(d => `${d.dimension}=${d.status}`).join(', ');
  return `${row.text ?? row.kind ?? '상세 근거 확인'} [${row.scope_or_note ?? row.scope ?? '범위 미기록'}${state}${dimensions ? `; ${dimensions}` : ''}]`;
};
const evidenceList = rows => (rows ?? []).map(evidenceText).join(' / ');

function formatGame(game) {
  const context = game.core_experience_question?.context ?? game.objective_core ?? [];
  const activity = context.find(row => row.dimension === 'D3');
  const required = (game.missing ?? []).filter(row => row.blocking_worth_trying);
  const optional = (game.missing ?? []).filter(row => !row.blocking_worth_trying);
  const unknown = [
    ...required.map(row => `[필수] ${row.text}`),
    ...optional.slice(0, 3).map(row => row.text),
  ];
  if (optional.length > 3) unknown.push(`추가 ${optional.length - 3}건은 ${details(game)}에서 확인`);
  return [
    `- ${title(game)} — ${game.status}`,
    `  긍정 근거: ${evidenceList(game.positive) || '현재 연결된 긍정 근거 없음'}`,
    `  주요 활동: ${activity?.description ?? '미기록 — 활동 부재를 뜻하지 않음'}${activity ? ` [${activity.status}; ${activity.scope ?? '범위 미기록'}]` : ''}`,
    `  판본·범위: ${game.edition_scope ?? '미기록'}`,
    `  확인된 우려: ${evidenceList(game.concerns) || '현재 연결된 우려 없음; 우려 부재의 증명은 아님'}`,
    `  미확인 정보: ${unknown.join(' / ') || '현재 기록된 추가 공백 없음; 모든 구매 조건을 검수한 것은 아님'}`,
    `  원문 근거·출처·전체 미확인: ${details(game)}`,
  ].join('\n');
}

/** Same fields per game enable comparison without inventing differences or a winner. */
export function formatRecommendationList(view, { includeRemaining = false } = {}) {
  requireValue(view?.schema_version === 'multiple-recommendation-view/1', 'Multiple recommendation view required');
  const total = view.main.length + view.more_supported.length;
  const shown = includeRemaining ? [...view.main, ...view.more_supported] : view.main;
  const lines = ['\n[복수 게임 추천 · 현재 입력의 판단 결과]',
    '표시 순서는 기존 입력 순서이며 적합도 순위가 아닙니다. 게임별 근거를 같은 항목으로 비교하세요.',
    ...(view.isolated ? ['격리 실행의 표시 대상만 포함합니다. pending/holdout 미확인은 그대로이며 정식 카탈로그 승인이 아닙니다.'] : []),
    `주 추천 · supported ${total}개 (${shown.length}개 표시)`,
    ...(shown.length ? shown.map(formatGame) : ['현재 주 추천 없음. 다른 상태의 후보로 수를 채우지 않습니다.'])];
  if (!includeRemaining && view.more_supported.length) lines.push(
    `나머지 supported ${view.more_supported.length}개: recommendations all 로 전체 확인 (우열에 따른 제외 아님)`);
  lines.push(`\n조건부 대안 · caution ${view.conditional.length}개 (주 추천과 구분; 우려의 중요도를 임의로 낮추지 않음)`,
    ...(view.conditional.length ? view.conditional.map(formatGame) : ['현재 조건부 대안 없음']));
  lines.push(`\n추가 확인 후보 · insufficient ${view.needs_review.length}개 (최종 추천 수에 포함하지 않음)`);
  for (const game of view.needs_review) {
    const required = (game.missing ?? []).filter(row => row.blocking_worth_trying);
    lines.push(`- ${title(game)} — insufficient`,
      `  필수 확인: ${required.map(row => `[${row.remediation?.owner ?? '담당 미기록'}] ${row.text}`).join(' / ') || '상세 기록에서 부족 이유 확인'}`,
      `  상세 근거: ${details(game)}`);
  }
  lines.push(`\n추천 제외 · conflict ${view.excluded.length}개 (주 추천·조건부 대안에서 제외)`);
  for (const game of view.excluded) lines.push(`- ${title(game)} — conflict`,
    `  충돌 근거: ${evidenceList(game.concerns) || '기존 판단의 상세 근거 확인'}; ${details(game)}`);
  lines.push('\n구매 전 직접 확인 · 아래 항목은 모든 후보에서 시스템 평가 범위 밖입니다.',
    '- 게임 분량·콘텐츠 볼륨: 미검수. 원하는 플레이 시간·분량을 확인하세요.',
    '- 현재 가격·구매 판본: 미확인. 구매할 지역·상점·DLC 구성을 확인하세요.',
    '- 최신 사용자 리뷰·주요 불만: 수집하지 않음. 최근 리뷰와 대상 버전을 확인하세요.',
    '게임플레이의 예상 선호 일치는 구매 만족을 보장하지 않습니다. 반복 만족은 기존 판단대로 별도 미확인입니다.');
  return lines.join('\n');
}
