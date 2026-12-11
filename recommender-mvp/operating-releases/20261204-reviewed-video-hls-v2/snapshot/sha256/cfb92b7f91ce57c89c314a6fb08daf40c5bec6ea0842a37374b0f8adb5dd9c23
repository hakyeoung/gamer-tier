import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { aggregate, csv } from './analytics.mjs';
import { webConfig } from './config.mjs';

export function runStats(args = process.argv.slice(2)) {
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!['--from', '--to', '--timezone', '--format', '--table', '--output'].includes(args[i]) || !args[i + 1])
      throw new Error('사용법: stats.mjs [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--format json|csv] [--table daily|games|totals] [--output 파일] [--timezone Asia/Seoul]');
    if (Object.hasOwn(options, args[i].slice(2))) throw new Error('중복 옵션');
    options[args[i].slice(2)] = args[i + 1];
  }
  for (const key of ['from', 'to']) if (options[key] && (!/^\d{4}-\d{2}-\d{2}$/.test(options[key]) || !Number.isFinite(Date.parse(options[key])) || new Date(options[key]).toISOString().slice(0, 10) !== options[key])) throw new Error('날짜 형식 오류');
  if (options.from && options.to && options.from > options.to) throw new Error('기간 순서 오류');
  const format = options.format ?? 'json', table = options.table ?? 'daily';
  if (!['json', 'csv'].includes(format) || !['daily', 'games', 'totals'].includes(table)) throw new Error('형식/테이블 오류');
  const config = webConfig();
  const report = aggregate({ root: config.analyticsRoot, environment: config.environment, from: options.from, to: options.to, timezone: options.timezone });
  const rows = (table === 'totals' ? [report.totals] : report[table]).map(row => ({ environment: config.environment, ...row }));
  const columns = ['environment', ...(table === 'daily' ? ['date', ...Object.keys(report.totals)] : table === 'totals' ? Object.keys(report.totals) :
    ['appid', 'interest_yes', 'interest_no', 'interest_unknown', 'interest_unanswered', 'new_positive', 'known_positive'])];
  const output = format === 'json' ? JSON.stringify(report, null, 2) + '\n' : csv(rows, columns);
  if (options.output) writeFileSync(options.output, output, { mode: 0o600, flag: 'wx' });
  else process.stdout.write(output);
  return report;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runStats();
