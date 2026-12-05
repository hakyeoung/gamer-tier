import { readFileSync } from 'node:fs';
import { developmentInformationBindings } from './development-catalog.mjs';

export const informationSlot = id => `experience:${id}`;
export const retiredInformationFacets = new Set(['Q10_a', 'Q10_b', 'Q12_a']);
export function loadInformationExperiences() {
  const data = JSON.parse(readFileSync(new URL('./information-experiences.json', import.meta.url), 'utf8'));
  if (data.schema_version !== 'information-experiences/1' || !Array.isArray(data.experiences) ||
    new Set(data.experiences.map(e => e.id)).size !== data.experiences.length) throw new Error('독립 정보 경험 정의 오류');
  return data.experiences;
}

// A reviewed connection, not a new game fact. Both planner and recommender use
// this function and the exact same clauses/statuses. No gameplay-name branches.
export function resolveInformationExperience(id, bank, features) {
  const definition = loadInformationExperiences().find(e => e.id === id);
  if (!definition) throw new Error(`알 수 없는 독립 경험: ${id}`);
  if (!Array.isArray(definition.legacy_facets) || !definition.legacy_facets.every(id =>
    bank.questions.some(q => q.facets.some(f => f.id === id)))) throw new Error('독립 경험의 원 질문 근거 누락');
  const bindings = definition.bindings.map(binding => {
    const game = features.games.find(game => game.appid === binding.appid);
    if (!game || !bank.metadata.games.some(g => g.appid === game.appid)) throw new Error('개발용 범위 밖 정보 경험 연결');
    if (typeof binding.scope !== 'string' || !binding.scope.trim() || !Array.isArray(binding.claims) || !binding.claims.length ||
      !Array.isArray(binding.limits) || !binding.limits.length ||
      !['documented_cue', 'bounded_rule_inference', 'documented_intent', 'documented_location'].includes(binding.basis)) {
      throw new Error('독립 경험 범위·근거 종류·한계 오류');
    }
    const dimensions = binding.claims.map(claim => {
      const fact = game.dimensions[claim.dimension];
      const evidence = fact && features.evidence.find(e => e.id === fact.evidence_ref);
      return { ...structuredClone(fact ?? { status: 'unknown', scope: 'not_recorded' }), dimension: claim.dimension, excerpt: claim.excerpt,
        claim_supported: Boolean(evidence && fact.description?.includes(claim.excerpt)),
        source: { document: 'questions/roguelike_10games_features_v010.json', evidence_ref: fact?.evidence_ref ?? null } };
    });
    return { ...structuredClone(binding), appid: game.appid, target: informationSlot(id), semantic_id: id,
      dimensions, usable: dimensions.every(d => d.claim_supported && ['confirmed', 'partial'].includes(d.status)),
      source_status: dimensions.some(d => d.status === 'unknown') ? 'unknown'
        : dimensions.some(d => d.status === 'partial') ? 'partial' : 'confirmed',
      source: `recommender-mvp/information-experiences.json#${id}/${game.appid}` };
  });
  for (const entry of definition.deferred) if (!bank.metadata.games.some(g => g.appid === entry.appid)) throw new Error('범위 밖 보류 기록');
  return { ...definition, bindings: [...bindings, ...developmentInformationBindings(bank, features, id)] };
}
