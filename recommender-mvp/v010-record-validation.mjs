// Validate the unchanged v0.10 record definitions; no catalog or user data reads.
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

let schema;
const requireValue = (value, message) => { if (!value) throw new Error(message); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function matches(value, rule, root) {
  const supported = new Set(['$ref', 'type', 'const', 'enum', 'allOf', 'anyOf', 'oneOf', 'if', 'then', 'else',
    'minLength', 'maxLength', 'pattern', 'minItems', 'maxItems', 'uniqueItems', 'items', 'required', 'properties',
    'additionalProperties', 'minimum', 'maximum', 'minProperties', 'maxProperties', 'title', 'description', '$comment']);
  requireValue(Object.keys(rule).every(key => supported.has(key)), 'v0.10 schema changed: unsupported keyword requires validator review');
  if (rule.$ref) {
    requireValue(rule.$ref.startsWith('#/'), 'Only local v0.10 record schema references are supported');
    return matches(value, rule.$ref.slice(2).split('/').reduce((v, key) => v[key], root), root);
  }
  if (rule.type) {
    const types = Array.isArray(rule.type) ? rule.type : [rule.type];
    if (!types.some(type => ({ null: value === null, object: object(value), array: Array.isArray(value),
      string: typeof value === 'string', boolean: typeof value === 'boolean',
      integer: Number.isSafeInteger(value), number: typeof value === 'number' && Number.isFinite(value) })[type])) return false;
  }
  if ('const' in rule && !isDeepStrictEqual(value, rule.const)) return false;
  if (rule.enum && !rule.enum.some(v => isDeepStrictEqual(v, value))) return false;
  if (rule.allOf && !rule.allOf.every(r => matches(value, r, root))) return false;
  if (rule.anyOf && !rule.anyOf.some(r => matches(value, r, root))) return false;
  if (rule.oneOf && rule.oneOf.filter(r => matches(value, r, root)).length !== 1) return false;
  if (rule.if && !matches(value, matches(value, rule.if, root) ? rule.then ?? {} : rule.else ?? {}, root)) return false;
  if (typeof value === 'number' && (value < (rule.minimum ?? -Infinity) || value > (rule.maximum ?? Infinity))) return false;
  if (typeof value === 'string' && (value.length < (rule.minLength ?? 0) || value.length > (rule.maxLength ?? Infinity) || rule.pattern && !new RegExp(rule.pattern).test(value))) return false;
  if (Array.isArray(value)) {
    if (value.length < (rule.minItems ?? 0) || value.length > (rule.maxItems ?? Infinity)) return false;
    if (rule.uniqueItems && value.some((v, i) => value.slice(0, i).some(other => isDeepStrictEqual(v, other)))) return false;
    if (rule.items && !value.every(v => matches(v, rule.items, root))) return false;
  }
  if (object(value)) {
    if (Object.keys(value).length < (rule.minProperties ?? 0) || Object.keys(value).length > (rule.maxProperties ?? Infinity)) return false;
    if ((rule.required ?? []).some(key => !Object.hasOwn(value, key))) return false;
    for (const [key, item] of Object.entries(value)) {
      const child = rule.properties && Object.hasOwn(rule.properties, key) ? rule.properties[key] : undefined;
      if (child && !matches(item, child, root)) return false;
      if (!child && rule.additionalProperties === false) return false;
      if (!child && object(rule.additionalProperties) && !matches(item, rule.additionalProperties, root)) return false;
    }
  }
  return true;
}

const visit = function* (value) {
  if (!value || typeof value !== 'object') return;
  if (!Array.isArray(value)) yield value;
  for (const item of Object.values(value)) yield* visit(item);
};

export function validateV010Records(game, evidence) {
  schema ??= JSON.parse(readFileSync(new URL('../questions/roguelike_features_v010.schema.json', import.meta.url), 'utf8'));
  requireValue(matches(game, schema.$defs.game, schema), 'v0.10 game record schema mismatch');
  requireValue(Array.isArray(evidence) && evidence.length && evidence.every(e => matches(e, schema.$defs.evidence, schema)),
    'v0.10 evidence record schema mismatch');
  const ids = new Set(evidence.map(e => e.id));
  requireValue(ids.size === evidence.length, 'Duplicate objective evidence ID');
  for (const row of visit(game)) {
    for (const ref of [...(row.evidence_refs ?? []), ...(row.evidence_ref ? [row.evidence_ref] : [])]) {
      requireValue(ids.has(ref), `Missing objective evidence: ${ref}`);
    }
  }
  const d4 = game.dimensions.D4, d5 = game.dimensions.D5;
  const known = new Set(d4.growth_operations.map(row => row.action));
  const unknown = d4.unresolved_actions.map(row => row.action);
  requireValue(new Set(unknown).size === unknown.length && unknown.every(action => !known.has(action)) &&
    ['acquire', 'replace', 'upgrade', 'remove_refine'].every(action => known.has(action) || unknown.includes(action)), 'Incomplete growth action states');
  const units = new Map(d5.challenge_units.map(row => [row.id, row]));
  requireValue(units.size === d5.challenge_units.length, 'Duplicate challenge unit');
  for (const row of units.values()) {
    const seen = new Set([row.id]);
    let parent = row.parent_unit_id;
    while (parent !== null) {
      requireValue(units.has(parent) && !seen.has(parent), 'Invalid/cyclic challenge unit');
      seen.add(parent); parent = units.get(parent).parent_unit_id;
    }
  }
  for (const row of [...d4.growth_operations, ...d5.reset_events, ...d5.progression]) requireValue(units.has(row.unit_id), 'Unknown challenge unit');
  for (const row of d5.persistent_state) requireValue(units.has(row.from_unit_id) && units.has(row.to_unit_id), 'Unknown persistence unit');
  return game;
}
