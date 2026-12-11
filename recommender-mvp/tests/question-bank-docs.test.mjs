import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = new URL('../../', import.meta.url);
const bankBytes = await readFile(new URL('questions/roguelike_question_bank_v03.json', root));
const bank = JSON.parse(bankBytes);
const markdown = await readFile(new URL('questions/roguelike_question_bank_v03.md', root), 'utf8');
const decodeCell = cell => cell.replaceAll('&#124;', '|').replaceAll('<br>', '\n');
function parseMappings(text) {
  return text.split('\n').filter(line => /^\| `Q\d+_[a-z]` \|/.test(line)).map(line => {
    const cells = line.split('|').slice(1, -1).map(cell => decodeCell(cell.trim()));
    assert.equal(cells.length, 7);
    return { facet_id: cells[0].slice(1, -1), appid: Number(cells[1]), game: cells[2],
      scope_or_note: cells[3], source_status: cells[4], source_dimensions: cells[5].split(', '), source_document: cells[6] };
  });
}
const expectedMappings = bank.questions.flatMap(question => (question.facets ?? [])
  .flatMap(facet => facet.supported_examples.map(example => ({ facet_id: facet.id, ...example }))));

test('모든 질문의 문구·항목·설명·노출 조건·추가 설정이 현재 JSON과 대응한다', () => {
  const sections = [...markdown.matchAll(/^### ([A-Z0-9-]+) · (.+)\n([\s\S]*?)(?=^### |^## |$(?![\s\S]))/gm)];
  assert.deepEqual(sections.map(section => section[1]), bank.questions.map(question => question.id));
  const standard = new Set(['id', 'title', 'dimension', 'priority', 'mode', 'prompt', 'answer_options', 'facets', 'ask_when', 'interpretation', 'enabled_in_10game_mvp']);
  for (const question of bank.questions) {
    const section = sections.find(row => row[1] === question.id);
    assert.equal(section[2], question.title);
    const body = section[3];
    for (const [label, value] of [['질문', question.prompt], ['노출 조건', question.ask_when], ['해석', question.interpretation]]) {
      assert.ok(body.split('\n').includes(`**${label}:** ${value}`), `${question.id}/${label}`);
    }
    for (const [label, value] of [['차원', question.dimension], ['우선순위', question.priority], ['응답 방식', question.mode], ['MVP 활성', question.enabled_in_10game_mvp]]) {
      assert.ok(body.includes(`**${label}:** \`${value}\``));
    }
    assert.ok(body.includes(`**응답:** ${question.answer_options.length ? question.answer_options.join(' / ') : '질문 응답 없음'}`));
    assert.deepEqual([...body.matchAll(/^#### (\S+)$/gm)].map(row => row[1]), (question.facets ?? []).map(facet => facet.id));
    for (const facet of question.facets ?? []) {
      const facetBody = body.split(`#### ${facet.id}\n`)[1].split(/^#### /m)[0];
      assert.ok(facetBody.includes(`**항목:** ${facet.text}`));
      if (facet.description) assert.ok(facetBody.includes(`**설명:** ${facet.description}`));
      if (facet.display_when) assert.ok(facetBody.includes(`**표시 조건:** \`${facet.display_when}\``));
    }
    const expectedExtra = Object.fromEntries(Object.entries(question).filter(([key]) => !standard.has(key)));
    const extra = body.match(/\*\*추가 설정:\*\*\n\n```json\n([\s\S]*?)\n```/);
    assert.deepEqual(extra ? JSON.parse(extra[1]) : {}, expectedExtra);
  }
});

test('전체 예시와 범위·상태·출처가 JSON과 같고 Q12 이동이 반영됐다', () => {
  const actual = parseMappings(markdown);
  assert.deepEqual(actual, expectedMappings);
  assert.equal(new Set(actual.map(row => `${row.facet_id}/${row.appid}`)).size, actual.length);
  assert.ok(actual.some(row => row.facet_id === 'Q06_b' && row.appid === 646570));
  assert.ok(actual.some(row => row.facet_id === 'Q12_a' && row.appid === 247080));
  assert.ok(!actual.some(row => row.facet_id === 'Q12_b' && row.appid === 247080));
  assert.ok(!actual.some(row => row.facet_id === 'Q08_a' && row.appid === 250900));
});

test('예시 누락·확인 상태 훼손을 탐지하며 메타데이터·기준 JSON 지문을 보존한다', () => {
  const row = markdown.split('\n').find(line => /^\| `Q\d+_[a-z]` \|/.test(line));
  assert.throws(() => assert.deepEqual(parseMappings(markdown.replace(row, '')), expectedMappings));
  const cells = row.split('|');
  cells[5] = cells[5].trim() === 'confirmed' ? ' partial ' : ' confirmed ';
  const changed = cells.join('|');
  assert.notEqual(changed, row);
  assert.throws(() => assert.deepEqual(parseMappings(markdown.replace(row, changed)), expectedMappings));
  const metadata = markdown.split('## 원본 JSON 메타데이터')[1].match(/```json\n([\s\S]*?)\n```/)[1];
  assert.deepEqual(JSON.parse(metadata), bank.metadata);
  assert.ok(markdown.includes(createHash('sha256').update(bankBytes).digest('hex')));
  assert.ok(markdown.includes('doc-sync-1'));
});

test('문서 동기화 check 명령은 현재 문서를 읽기 전용으로 확인한다', () => {
  const output = execFileSync(process.execPath, [fileURLToPath(new URL('../sync-question-bank-doc.mjs', import.meta.url)), '--check'],
    { cwd: fileURLToPath(root), encoding: 'utf8', windowsHide: true });
  assert.match(output, /doc-sync-1/);
});
