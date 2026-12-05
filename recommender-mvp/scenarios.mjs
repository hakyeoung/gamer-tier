// Reproducible inputs only. All feature mappings still come from the bank.
export const SCENARIOS = {
  brain: [
    ['Q04', { Q04_a: 'neutral', Q04_b: 'like' }],
    ['Q01', { Q01_a: 'unknown', Q01_b: 'unknown' }],
    ['Q02', { Q02_a: 'neutral', Q02_b: 'like' }],
  ],
  both: [
    ['Q04', { Q04_a: 'unknown', Q04_b: 'unknown' }],
    ['Q01', { Q01_a: 'like', Q01_b: 'like' }],
    ['Q02', { Q02_a: 'neutral', Q02_b: 'neutral', Q02_c: 'unknown' }],
  ],
  rhythm: [
    ['Q04', { Q04_a: 'like', Q04_b: 'neutral' }],
    ['Q01', { Q01_a: 'like', Q01_b: 'neutral' }],
    ['Q02', { Q02_a: 'neutral', Q02_b: 'neutral', Q02_c: 'like' }],
    ['Q02-R', 'avoid_beat_input'],
  ],
  uncertain: [
    ['Q04', { Q04_a: 'unknown', Q04_b: 'neutral' }],
    ['Q01', { Q01_a: 'neutral', Q01_b: 'unknown' }],
    ['Q02', { Q02_a: 'unknown', Q02_b: 'neutral' }],
  ],
  missing: [['Q01', { Q01_a: 'avoid', Q01_b: 'neutral' }]],
  duplicate: [
    ['Q04', { Q04_a: 'neutral', Q04_b: 'like' }],
    ['Q01', { Q01_a: 'unknown', Q01_b: 'unknown' }],
    ['Q02', { Q02_a: 'neutral', Q02_b: 'like' }],
    ['Q06', { Q06_a: 'like', Q06_b: 'neutral', Q06_c: 'like' }],
  ],
  units: [
    ['Q04', { Q04_a: 'neutral', Q04_b: 'like' }],
    ['Q01', { Q01_a: 'unknown', Q01_b: 'unknown' }],
    ['Q02', { Q02_a: 'neutral', Q02_b: 'like' }],
    ['Q06', { Q06_a: 'avoid', Q06_b: 'neutral', Q06_c: 'like' }],
  ],
  // Reproduction fixture from diagnostic-review.md, not game-level feedback.
  actual: [
    ['Q04', { Q04_a: 'like', Q04_b: 'like' }],
    ['Q01', { Q01_a: 'like', Q01_b: 'avoid' }],
    ['Q02', { Q02_a: 'like', Q02_b: 'like', Q02_c: 'avoid' }],
    ['Q06', { Q06_a: 'like', Q06_b: 'like', Q06_c: 'like' }],
    ['Q08', { Q08_a: 'like', Q08_b: 'neutral' }],
  ],
};

export function playScenario(session, name) {
  if (!Object.hasOwn(SCENARIOS, name)) throw new Error(`알 수 없는 시나리오: ${name}`);
  for (const [id, answer] of SCENARIOS[name]) session.answer(id, answer);
  return session.snapshot();
}
