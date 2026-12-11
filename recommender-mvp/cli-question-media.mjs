import { pathToFileURL } from 'node:url';
import { loadDiscoverInputs } from './discover-inputs.mjs';
import { loadExperienceQuestions, resolveExperienceQuestion } from './experience-questions.mjs';
import { coreExperienceQuestion, formatCoreExperienceQuestion } from './recommendation.mjs';
import { createDevelopmentSession } from './development-session.mjs';
import { loadQuestionMediaCatalog, loadReviewedMovieSnapshots, fetchSteamMovies, buildQuestionMediaView, formatQuestionMedia } from './question-media.mjs';

export async function buildQuestionPreviews({ questionId = null, appid = null, refresh = false,
  catalogState = loadQuestionMediaCatalog(), fetchImpl = globalThis.fetch } = {}) {
  if (questionId && appid) throw new Error('Choose --question or --game');
  const base = await loadDiscoverInputs(), previews = [];
  if (!appid) {
    const definition = loadExperienceQuestions(base.input.bank, { version: 2 }).questions.find(q => q.id === (questionId ?? 'E_TURN'));
    if (!definition) throw new Error('Unknown existing experience question');
    const question = resolveExperienceQuestion(definition, base.input.bank, base.features);
    previews.push({ kind: 'general', question, text: `${question.id} · ${question.title}\n${question.prompt}\n` + question.answer_options.map((label,i) => `${i+1}=${label}`).join(', ') });
  }
  if (appid || !questionId) {
    const id = appid ?? 2131010;
    let question;
    if (id === 2131010) {
      const { createCandidateRuntime } = await import('./experiments/post-2023-discovery-2026-11-15/run.mjs');
      question = (await createCandidateRuntime(id)).question;
    } else {
      if (!base.input.bank.metadata.games.some(g => g.appid === id)) throw new Error('Only existing ten or the explicitly scoped TLBU experiment');
      question = coreExperienceQuestion(createDevelopmentSession(base.input, base.envelope), id);
    }
    previews.push({ kind: 'core', question, text: formatCoreExperienceQuestion(question) + '\n1=like, 2=avoid, 3=neutral, 4=unknown' });
  }
  const catalog = catalogState.catalog;
  let moviesByAppid = catalogState.status === 'available' ? loadReviewedMovieSnapshots(catalog) : {};
  if (refresh && catalogState.status === 'available') {
    const appids = [...new Set(catalog.references.filter(ref => previews.some(p => p.kind === ref.target.kind &&
      (p.kind === 'general' ? p.question.id === ref.target.question_id : p.question.appid === ref.target.appid))).map(ref => ref.appid))];
    const results = await Promise.allSettled(appids.map(id => fetchSteamMovies(id, { fetchImpl })));
    moviesByAppid = Object.fromEntries(results.map((result,i) => [appids[i], result.status === 'fulfilled' ? result.value : { status: 'unavailable', movies: [] }]));
  }
  return previews.map(preview => ({ ...preview, media: buildQuestionMediaView({ question: preview.question, kind: preview.kind, catalogState, moviesByAppid }) }));
}
export async function runMediaCLI(args, { stdout = process.stdout, fetchImpl = globalThis.fetch } = {}) {
  if (args.length === 1 && args[0] === '--help') {
    stdout.write('질문 이해 보조 미리보기 (응답을 수집/변경하지 않음)\n--question <기존 경험 ID> 또는 --game <App ID>\n--refresh: Steam 영상 목록만 재확인; 실패해도 질문 표시\n--json: 추후 UI용 구조화 출력\n기본: E_TURN 두 게임 예시와 The Land Beneath Us 주요 활동 질문\n'); return;
  }
  const options = {}, seen = new Set(); let json = false;
  for (let i=0; i<args.length; i++) {
    const arg = args[i]; if (seen.has(arg)) throw new Error('Duplicate option'); seen.add(arg);
    if (arg === '--refresh') options.refresh = true;
    else if (arg === '--json') json = true;
    else if (['--question','--game'].includes(arg) && args[i+1] && !args[i+1].startsWith('--')) {
      const value = args[++i]; if (arg === '--game') { if (!/^\d+$/.test(value)) throw new Error('Invalid App ID'); options.appid = Number(value); if (!Number.isSafeInteger(options.appid) || options.appid <= 0) throw new Error('Invalid App ID'); }
      else options.questionId = value;
    } else throw new Error('Usage: cli-question-media.mjs [--question <id> | --game <appid>] [--refresh] [--json]');
  }
  const previews = await buildQuestionPreviews({ ...options, fetchImpl });
  stdout.write(json ? JSON.stringify(previews, null, 2) + '\n'
    : previews.map(p => p.text + '\n' + formatQuestionMedia(p.media)).join('\n\n') + '\n');
  return previews;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  runMediaCLI(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 2; });
