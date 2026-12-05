import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const bankURL = new URL('../questions/roguelike_question_bank_v03.json', import.meta.url);
const markdownURL = new URL('../questions/roguelike_question_bank_v03.md', import.meta.url);
const revision = 'doc-sync-1';
const tableCell = value => String(value).replaceAll('|', '&#124;').replaceAll('\n', '<br>');
const standardQuestionFields = new Set(['id', 'title', 'dimension', 'priority', 'mode', 'prompt',
  'answer_options', 'facets', 'ask_when', 'interpretation', 'enabled_in_10game_mvp']);

// Documentation only. No engine import, preference inference, or bank mutation.
export function renderQuestionBankMarkdown(bank, bankSha256) {
  const exampleCount = bank.questions.reduce((total, question) => total + (question.facets ?? [])
    .reduce((count, facet) => count + facet.supported_examples.length, 0), 0);
  const lines = [
    `# 대표 게임 10종 기반 선호 질문 은행 v${bank.metadata.version}`,
    '',
    `문서 revision: **${revision}** (2026-11-12). 실행 기준: [질문 JSON](roguelike_question_bank_v03.json).`,
    `기준 JSON SHA-256: \`${bankSha256}\`. 매핑 revision: \`${bank.metadata.mapping_revision}\`.`,
    '',
    '이 문서는 JSON의 질문·설명·조건·예시를 동기화한 내부 참고 문서다. 질문 은행 JSON, 질문 선택 로직, 추천 결과는 변경하지 않았다. 목록에 없는 게임을 특징 부재로 해석하지 않는다.',
    '',
    '## 문서 변경 이력',
    '',
    '- 2026-11-12 / doc-sync-1: 현재 JSON에 맞춰 질문 문구·설명·노출 조건을 동기화했다. Q06_b의 획득·선택·조합 문구와 즉석 교체 제외 설명, Q08의 독립 평가 문구를 반영했다.',
    `- 기존 Markdown 대비 예시 12건 추가, 1건 제거(그중 NecroDancer의 Q12_b → Q12_a 이동 1건), 순증 11건이다. 현재 JSON의 예시 ${exampleCount}건을 범위·상태·출처와 함께 보존한다.`,
    '- 과거 문서와 v0.1~v0.3 작성 이력은 [읽기 전용 역사 원본](../recommender-mvp/fixtures/v03-review1/questions/roguelike_question_bank_v03.md)에 보존했다. 이 문서 revision은 질문 은행 v0.4 전환이 아니다.',
    '',
    '이 문서는 `node recommender-mvp/sync-question-bank-doc.mjs --write`로 생성한다. 수기 수정 대신 JSON과의 대응을 검사하는 `--check`를 사용한다. JSON 자체의 변경은 별도 결정 사항이다.',
    '',
    '## 질문 정의',
    '',
  ];
  for (const question of bank.questions) {
    lines.push(`### ${question.id} · ${question.title}`, '',
      `**차원:** \`${question.dimension}\``,
      `**우선순위:** \`${question.priority}\``,
      `**응답 방식:** \`${question.mode}\``,
      `**MVP 활성:** \`${question.enabled_in_10game_mvp}\``, '',
      `**질문:** ${question.prompt}`, '',
      `**응답:** ${question.answer_options.length ? question.answer_options.join(' / ') : '질문 응답 없음'}`, '');
    for (const facet of question.facets ?? []) {
      lines.push(`#### ${facet.id}`, '', `**항목:** ${facet.text}`, '');
      if (facet.description) lines.push(`**설명:** ${facet.description}`, '');
      if (facet.display_when) lines.push(`**표시 조건:** \`${facet.display_when}\``, '');
    }
    lines.push(`**노출 조건:** ${question.ask_when}`, '', `**해석:** ${question.interpretation}`, '');
    const extra = Object.fromEntries(Object.entries(question).filter(([key]) => !standardQuestionFields.has(key)));
    if (Object.keys(extra).length) lines.push('**추가 설정:**', '', '```json', JSON.stringify(extra, null, 2), '```', '');
  }
  lines.push('## 내부 매핑: JSON의 긍정 사례', '',
    '비활성 문항의 기록도 포함한다. confirmed/partial은 문서상 확인 범위이며 실제 만족도나 적합도 점수가 아니다. 범위·예외를 줄이지 않고 JSON 그대로 표시한다.', '',
    '| facet_id | appid | game | scope_or_note | source_status | source_dimensions | source_document |',
    '|---|---:|---|---|---|---|---|');
  for (const question of bank.questions) {
    for (const facet of question.facets ?? []) {
      for (const example of facet.supported_examples) {
        lines.push(`| \`${facet.id}\` | ${example.appid} | ${tableCell(example.game)} | ${tableCell(example.scope_or_note)} | ${example.source_status} | ${tableCell(example.source_dimensions.join(', '))} | ${tableCell(example.source_document)} |`);
      }
    }
  }
  const emptyFacets = bank.questions.flatMap(question => question.facets ?? [])
    .filter(facet => !facet.supported_examples.length).map(facet => `\`${facet.id}\``);
  if (emptyFacets.length) lines.push('', `${emptyFacets.join(', ')}: 현재 JSON의 긍정 예시가 비어 있다. 기능 부재의 증거가 아니다.`);
  lines.push('', '## 원본 JSON 메타데이터', '',
    '게임 범위, 설계·문구 원칙, 선택·중단 조건, 보류 매핑과 그 이유를 생략하지 않고 보존한다.', '',
    '```json', JSON.stringify(bank.metadata, null, 2), '```', '');
  return lines.join('\n');
}

async function main() {
  const mode = process.argv[2] ?? '--check';
  if (process.argv.length > 3 || !['--check', '--write'].includes(mode)) throw new Error('사용법: node recommender-mvp/sync-question-bank-doc.mjs [--check|--write]');
  const raw = await readFile(bankURL);
  const expected = renderQuestionBankMarkdown(JSON.parse(raw), createHash('sha256').update(raw).digest('hex'));
  if (mode === '--write') {
    await writeFile(markdownURL, expected, 'utf8');
    console.log(`질문 은행 Markdown 동기화 완료: ${revision} (JSON 변경 없음)`);
  } else {
    if (await readFile(markdownURL, 'utf8') !== expected) throw new Error('질문 은행 Markdown이 JSON과 다름: --write로 문서만 동기화하세요.');
    console.log(`질문 은행 Markdown/JSON 동기화 확인: ${revision}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
