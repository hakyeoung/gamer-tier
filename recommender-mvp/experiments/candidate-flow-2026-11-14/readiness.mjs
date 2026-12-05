// Presentation of the engine's existing remediation contract; no new sufficiency rule.
export function classifyReadiness(game) {
  const mandatory = game.missing.filter(row => row.blocking_worth_trying);
  return { user_required: mandatory.filter(row => row.remediation.owner === 'user'),
    data_required: mandatory.filter(row => row.remediation.owner === 'data'),
    engine_required: mandatory.filter(row => row.remediation.owner === 'engine'),
    other_required: mandatory.filter(row => !['user', 'data', 'engine'].includes(row.remediation.owner)),
    optional_for_trying: game.missing.filter(row => !row.blocking_worth_trying),
    status: game.status };
}

export function formatPreflight(preflight) {
  const r = preflight.readiness, rows = values => values.map(row => `${row.id}: ${row.text}`).join(' / ') || '없음';
  return ['\n[질문 전 확인]',
    ...(r.data_required.length ? ['현재 필수 게임 데이터 검수가 부족합니다. 활동 선호를 답해도 이 데이터 부족은 남습니다.',
      `시스템 데이터 검수 필요: ${rows(r.data_required)}`, '이 부족은 사용자 답변으로 해결할 수 없습니다. 탐색과 활동 선호 기록은 계속할 수 있습니다.']
      : ['현재 확인된 필수 게임 데이터 부족은 없습니다.']),
    `사용자 응답으로 확인할 필수 조건: ${rows(r.user_required)}`,
    ...(r.engine_required.length || r.other_required.length ? [`시스템 판단 범위 검토 필요: ${rows([...r.engine_required, ...r.other_required])}`] : [])].join('\n');
}

export const meaning = status => ({
  insufficient: '필수 근거가 부족하여 판단을 보류합니다. 아래에서 사용자 응답과 시스템 검수 책임을 구분합니다.',
  supported: '문서화된 범위에서 시도 추천 근거가 충분합니다. 실제 만족·반복 만족의 확정 예측은 아닙니다.',
  caution: '긍정 근거와 중요한 우려가 함께 있습니다.',
  conflict: '문서화된 주요 활동 회피 또는 기존 필수 모드 조건과 충돌합니다.' })[status];
