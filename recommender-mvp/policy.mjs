// Selection and evidence policy, separate from the source question bank.
export const GAME_IDS = [250900, 1942280, 881100, 247080, 2379780,
  646570, 590380, 262060, 266510, 1868140];
export const START = ['Q04', 'Q01', 'Q02'];
export const FOLLOWUP = ['Q06', 'Q08', 'Q09', 'Q05', 'Q10', 'Q12', 'Q07', 'Q13'];
export const RATINGS = ['like', 'avoid', 'neutral', 'unknown'];
export const CONDITIONS = new Set([
  'only_if_verified_beat_synced_candidates_remain',
  'only_if_partial_carryover_distinguishes_candidates',
]);

// These are experience categories for explanation, NOT independent evidence
// weights. Broad interests and concrete experiences are intentionally separate.
const EXPERIENCE = {
  Q01_a: 'manual_attack', Q01_b: 'automatic_attack',
  Q02_a: 'real_time', Q02_b: 'turn_based', Q02_c: 'beat_synchronization',
  Q04_a: 'physical_challenge', Q04_b: 'cognitive_challenge',
  Q05_a: 'advance_preparation', Q05_b: 'situational_response',
  Q06_a: 'deck_building', Q06_b: 'equipment_building', Q06_c: 'unit_composition',
  Q07_a: 'effect_synergy', Q08_a: 'run_reset', Q08_b: 'campaign_progress',
  Q09_a: 'content_unlock', Q09_b: 'persistent_power', Q09_c: 'partial_carryover',
  Q10_a: 'explicit_warning', Q10_b: 'motion_warning',
  Q12_a: 'enemy_rule_learning', Q12_b: 'environment_learning',
  Q13_a: 'enemy_action_manipulation', Q13_b: 'threat_redirection',
};
export function reasonFamily(facetId) {
  return EXPERIENCE[facetId] ?? facetId;
}

export const GROUPS = ['positive_only', 'mixed', 'compatibility_caution', 'insufficient', 'concern_only', 'alternative_only'];
export const GROUP_LABELS = {
  positive_only: '긍정 근거 확인 · 잠정 후보',
  mixed: '긍정·우려 공존 · 확인 필요',
  insufficient: '비교 가능한 선호 근거 부족',
  concern_only: '명시적 회피와 일치하는 우려 확인',
  compatibility_caution: '박자 조작 어려움 · 기본 플레이 추천 우선순위 낮춤',
  alternative_only: '기본 리듬 플레이 추천 제한 · 관심 시 대안 모드 별도 검토',
};
