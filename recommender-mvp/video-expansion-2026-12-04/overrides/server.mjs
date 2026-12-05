import http from 'node:http';
import { accessSync, constants, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSessions, WebError, fields, requireInput } from './service.mjs';
import { cleanup } from './cleanup.mjs';
import { VISITOR_COOKIE } from './analytics.mjs';
import { webConfig } from './config.mjs';
import { CatalogReleases } from '../catalog-releases.mjs';
import { SteamImports, SteamImportError } from './steam-import.mjs';
import { runtimeReleases } from './runtime-releases.mjs';
import { UserStudy, CONSENT_NOTICE } from './user-study.mjs';
import { OperationalIdentity } from './operational-identity.mjs';

export const COOKIE = 'rogue_pilot';
export const PREPARATION_COOKIE = 'rogue_preparation';
const assets = new Map([
  ['/vendor/hls.light-1.7.3.mjs',['vendor/hls.light-1.7.3.mjs','text/javascript; charset=utf-8']],
  ['/vendor/hls.js-LICENSE',['vendor/hls.js-LICENSE','text/plain; charset=utf-8']],
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/reference-selection.mjs', ['reference-selection.mjs', 'text/javascript; charset=utf-8']],
  ['/steam-selection.mjs', ['steam-selection.mjs', 'text/javascript; charset=utf-8']],
  ['/question-video.mjs', ['question-video.mjs', 'text/javascript; charset=utf-8']],
  ['/segment-player.mjs', ['segment-player.mjs', 'text/javascript; charset=utf-8']],
  ['/game-images.json', ['game-images.json', 'application/json; charset=utf-8']],
  ['/user-study.mjs', ['user-study.mjs', 'text/javascript; charset=utf-8']],
  ['/steam-profile-help.mjs', ['steam-profile-help.mjs', 'text/javascript; charset=utf-8']],
  ['/steam-profile-help.css', ['steam-profile-help.css', 'text/css; charset=utf-8']],
  ['/help/steam-profile-address-copy-redacted.png', ['help/steam-profile-address-copy-redacted.png', 'image/png']],
]);
const gameImages = JSON.parse(readFileSync(new URL('./public/game-images.json', import.meta.url), 'utf8'));
for (const image of gameImages.images) {
  if (!Number.isSafeInteger(image.appid) || image.path !== `/game-images/${image.appid}.jpg`)
    throw new Error('Invalid reference image path');
  assets.set(image.path, [image.path.slice(1), 'image/jpeg']);
}
const routes = new Map([
  ['GET /api/study/config', 'study-config'],
  ['POST /api/session', 'create'], ['GET /api/session', 'get'],
  ['GET /api/activity-anchors', 'activity-anchors'],
  ['POST /api/preparation', 'prepare'], ['POST /api/steam/import', 'steam-import'],
  ['POST /api/activity-scope/preview', 'scope-preview'], ['POST /api/activity-scope', 'scope-apply'],
  ['GET /api/question', 'get'], ['POST /api/answers', 'answer'],
  ['POST /api/questions/extend', 'extend'],
  ['POST /api/question-intro', 'question-intro'],
  ['PATCH /api/answers', 'edit'], ['POST /api/recommendations', 'recommend'],
  ['GET /api/recommendations', 'get'], ['POST /api/feedback', 'feedback'],
  ['POST /api/visit', 'visit'], ['POST /api/recommendations/viewed', 'viewed'],
  ['POST /api/session/handoff', 'handoff'],
  ['POST /api/session/recover-start', 'recover-start'],
]);

async function bodyJSON(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) throw new WebError(415, 'JSON 요청이 필요합니다.');
  let size = 0; const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 32768) throw new WebError(413, '입력이 너무 깁니다. 의견을 조금 줄여 주세요.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new WebError(400, 'JSON 입력 형식을 확인해 주세요.'); }
}

export function createWebServer({ sessions = new WebSessions(), origin = null, secure = false, backendHost = null,
  steamImports = new SteamImports(),
  study = null,
  assetDirectory = new URL('./public/', import.meta.url),
  rateLimit = 120, creationLimit = 10, now = () => Date.now() } = {}) {
  const buckets = new Map();
  const rate = (key, max, window) => {
    const time = now();
    if (buckets.size >= 10000) for (const [id, bucket] of buckets) if (bucket.until <= time) buckets.delete(id);
    let bucket = buckets.get(key);
    if (!bucket || bucket.until <= time) {
      if (buckets.size >= 10000 && !bucket) throw new WebError(429, '요청이 많습니다. 잠시 후 다시 시도해 주세요.');
      bucket = { count: 0, until: time + window }; buckets.set(key, bucket);
    }
    if (++bucket.count > max) throw new WebError(429, '요청이 많습니다. 잠시 후 다시 시도해 주세요.');
  };
  const server = http.createServer(async (req, res) => {
    let ownerCredential;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' https://video.fastly.steamstatic.com; img-src 'self' https://cdn.akamai.steamstatic.com https://shared.fastly.steamstatic.com; media-src https://cdn.akamai.steamstatic.com https://video.fastly.steamstatic.com blob:; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    const json = (status, value) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); };
    try {
      const expected = new URL(origin ?? `http://localhost:${server.address().port}`);
      if (req.headers.host !== expected.host && req.headers.host !== backendHost)
        throw new WebError(403, '허용되지 않은 서버 주소입니다.');
      const url = new URL(req.url, expected);
      if (url.search) throw new WebError(400, '이 API는 URL로 세션 ID를 받지 않습니다.');
      if (['GET', 'HEAD'].includes(req.method) && assets.has(url.pathname)) {
        const [file, type] = assets.get(url.pathname);
        const bytes = readFileSync(new URL(file, assetDirectory));
        res.writeHead(200, { 'Content-Type': type, 'Content-Length': bytes.length });
        res.end(req.method === 'HEAD' ? undefined : bytes); return;
      }
      const studyActions = new Map([['GET /api/study/config','study-config'],['GET /api/study/session','study-session'],
        ...['consent','initial','omitted','after','finish','exposed'].map(key=>['POST /api/study/'+key,'study-'+key])]);
      const action = routes.get(`${req.method} ${url.pathname}`) ?? (study ? studyActions.get(`${req.method} ${url.pathname}`) : null);
      const scopeAction = action === 'scope-preview' || action === 'scope-apply';
      if (!action || (scopeAction && !sessions.activityScopeTesting)) throw new WebError(404, '요청한 화면이나 API가 없습니다.');
      rate(`ip:${req.socket.remoteAddress}`, rateLimit, 60000);
      if (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) throw new WebError(403, '동일한 사이트에서만 요청할 수 있습니다.');
      const mutation = req.method !== 'GET';
      if (mutation && (req.headers.origin !== expected.origin || req.headers['x-recommend-request'] !== '1'))
        throw new WebError(403, '요청 출처를 확인할 수 없습니다. 페이지를 새로 열어 주세요.');
      const body = mutation ? await bodyJSON(req) : null;
      const cookie = name => (req.headers.cookie ?? '').split(';').map(x => x.trim()).find(x => x.startsWith(`${name}=`))?.slice(name.length + 1);
      const credential = cookie(COOKIE);
      ownerCredential = credential;
      if(sessions.questionPolicy==='supported-first-b/1'&&req.headers['x-question-contract']!=='staged-budget/1'){
        let modern=false;try{modern=sessions.read(credential).question_policy==='supported-first-b/1';}catch{}
        if(modern||action==='create'||action==='handoff')throw new WebError(409,'새 질문 화면을 사용하려면 브라우저에서 페이지를 새로고침해 주세요. 기존 기록은 유지됩니다.','client_contract_changed');
      }
      const evaluatedView = view => {
        if (study) { try { study.capture(sessions.read(credential),view);view.study=study.summary(sessions.read(credential)); }
          catch { view.study={enabled:true,save_error:true};console.error('user_study_checkpoint_failed'); } }
        return view;
      };
      if (action==='study-config') { json(200,{enabled:Boolean(study),...(study?{notice:CONSENT_NOTICE}:{})});return; }
      if (action?.startsWith('study-')) { json(200,await study.handle(action.slice(6),credential,body));return; }
      const visit = () => {
        const identity = sessions.analytics.visit(cookie(VISITOR_COOKIE));
        res.setHeader('Set-Cookie', `${VISITOR_COOKIE}=${identity.token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000${secure ? '; Secure' : ''}`);
        return identity;
      };
      if (action === 'visit') {
        fields(body, []); visit(); json(200, { recorded: true }); return;
      }
      if (action === 'activity-anchors') {
        json(200, { games: await sessions.anchorGames() });
        return;
      }
      if (action === 'recover-start') {
        fields(body, ['start_id']);
        const token = cookie(VISITOR_COOKIE);
        if (!token) throw new WebError(401, '이 시작 요청의 브라우저를 확인할 수 없습니다.', 'start_owner_unavailable');
        const identity = sessions.analytics.visit(token);
        if (identity.token !== token) throw new WebError(401, '이 시작 요청의 브라우저를 확인할 수 없습니다.', 'start_owner_unavailable');
        const recovered = await sessions.recoverStart(identity, body.start_id);
        res.setHeader('Set-Cookie', `${COOKIE}=${recovered.credential}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(sessions.ttl / 1000)}${secure ? '; Secure' : ''}`);
        json(200, recovered.view);return;
      }
      if (action === 'prepare') {
        fields(body, []);
        rate(`prepare:${req.socket.remoteAddress}`, 20, 600000);
        const prepared = steamImports.prepare(cookie(PREPARATION_COOKIE), await sessions.preparationRelease());
        res.setHeader('Set-Cookie', `${PREPARATION_COOKIE}=${prepared.token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=900${secure ? '; Secure' : ''}`);
        json(201, prepared.view); return;
      }
      if (action === 'steam-import') {
        fields(body, ['preparation_id', 'account']);
        requireInput(typeof body.preparation_id === 'string' && typeof body.account === 'string');
        const controller = new AbortController();
        const abort = () => { if (!res.writableEnded) controller.abort(); };
        req.once('aborted', abort); res.once('close', abort);
        try {
          const release = await sessions.preparationRelease();
          json(200, await steamImports.import(cookie(PREPARATION_COOKIE), body.preparation_id, body.account, release.receipt, { signal: controller.signal }));
        } finally { req.removeListener('aborted', abort); res.removeListener('close', abort); }
        return;
      }
      if (action === 'create' || action === 'handoff') {
        if (action === 'create') {
          fields(body, ['start_id', 'anchors', 'reference_input', 'preparation_id', 'import_id', ...(study?['study_consent']:[])]);
          requireInput(body.study_consent===undefined||typeof body.study_consent==='boolean');
          requireInput(body.start_id === undefined || (typeof body.start_id === 'string' && /^[a-f\d-]{36}$/.test(body.start_id)));
        }
        rate(`create:${req.socket.remoteAddress}`, creationLimit, 3600000);
        let verified = {};
        if (action === 'create' && (body.preparation_id !== undefined || body.import_id !== undefined)) {
          requireInput(typeof body.preparation_id === 'string' && body.reference_input !== undefined && body.anchors === undefined);
          const release = await sessions.preparationRelease();
          const evidence = steamImports.evidence(cookie(PREPARATION_COOKIE), body.preparation_id, body.import_id, release.receipt, body.reference_input);
          verified = { steamImport: evidence.snapshot, preparationReceipt: release.receipt };
        }
        const result = action === 'create' ? await sessions.create(visit(), body.start_id, { anchors: body.anchors, reference_input: body.reference_input, ...verified })
          : await sessions.handoff(credential, body, visit);
        if (study) {
          const saved=sessions.read(result.credential);
          try { if (action==='create'&&body.study_consent===true) study.consent(saved,result.view);study.capture(saved,result.view);result.view.study=study.summary(saved); }
          catch { result.view.study={enabled:true,save_error:true};console.error('user_study_consent_save_failed'); }
        }
        const cookies = [`${COOKIE}=${result.credential}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(sessions.ttl / 1000)}${secure ? '; Secure' : ''}`];
        if (res.hasHeader('Set-Cookie')) cookies.push(res.getHeader('Set-Cookie'));
        res.setHeader('Set-Cookie', cookies);
        json(201, result.view); return;
      }
      // Ownership is checked on the server before any session-specific response.
      if (scopeAction) {
        const value = action === 'scope-preview' ? await sessions.previewActivityScope(credential, body)
          : await sessions.applyActivityScope(credential, body);
        json(200, value); return;
      }
      if (action === 'question-intro') {
        json(200, await sessions.acknowledgeQuestionIntro(credential, body)); return;
      }
      const value = action === 'viewed' ? await sessions.acknowledge(credential, body) : mutation
        ? await sessions.mutate(credential, action, body, req.headers['x-recommend-attempt']) : await sessions.get(credential);
      json(200, evaluatedView(value));
    } catch (error) {
      const known = error instanceof WebError || error instanceof SteamImportError;
      const status = known ? error.status : 503;
      if (study&&ownerCredential) study.error(ownerCredential,error.code,status);
      if (!known || status>=500) console.error(JSON.stringify({event:'web_request_failed',status,code:known?error.code??'operation_failed':'internal_error'}));
      if (status === 429) res.setHeader('Retry-After', '60');
      // Never return stack traces, filenames, original reports, or submitted text.
      json(status, { error: !known || status === 503 && !(error instanceof SteamImportError) ? '처리하거나 저장하지 못했습니다. 입력을 유지한 채 다시 시도해 주세요.' : error.message,
        ...(known && error.code ? { code: error.code } : {}) });
    }
  });
  server.requestTimeout = 15000; server.headersTimeout = 10000;
  const preparationCleanup = setInterval(() => steamImports.cleanup(), 60000); preparationCleanup.unref();
  server.on('close', () => { clearInterval(preparationCleanup); steamImports.dispose(); });
  return server;
}

function positiveInteger(env, key, fallback, max = Number.MAX_SAFE_INTEGER) {
  const value = env[key] ?? String(fallback);
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max) throw new Error(`Invalid ${key}`);
  return Number(value);
}

function launchConfig(env) {
  const production = env.NODE_ENV === 'production';
  const config = webConfig(env);
  const port = positiveInteger(env, 'WEB_PORT', 3100, 65535);
  const host = env.WEB_HOST ?? '127.0.0.1';
  const secure = env.WEB_SECURE_COOKIE === '1';
  const origin = new URL(env.WEB_ORIGIN ?? `http://localhost:${port}`);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.href !== `${origin.origin}/` || origin.username || origin.password)
    throw new Error('WEB_ORIGIN must be an HTTP(S) origin without a path or credentials');
  if (production && (!secure || origin.protocol !== 'https:'))
    throw new Error('공개 배포는 HTTPS WEB_ORIGIN과 WEB_SECURE_COOKIE=1이 필요합니다.');
  const backendHost = env.WEB_BACKEND_HOST || null;
  if (backendHost && !/^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::[0-9]{1,5})?$/i.test(backendHost))
    throw new Error('WEB_BACKEND_HOST must be the exact upstream Host value');
  if (production) {
    if (!env.WEB_DATA_ROOT || !isAbsolute(env.WEB_DATA_ROOT))
      throw new Error('운영 실행에는 WEB_DATA_ROOT 절대 경로가 필요합니다.');
    const data = realpathSync(env.WEB_DATA_ROOT);
    const code = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
    const location = relative(code, data);
    if (!location || (!isAbsolute(location) && location !== '..' && !location.startsWith(`..${sep}`)))
      throw new Error('WEB_DATA_ROOT는 배포 코드 폴더 밖에 두어야 합니다.');
    if (!statSync(data).isDirectory()) throw new Error('WEB_DATA_ROOT must be a directory');
    accessSync(data, constants.R_OK | constants.W_OK | constants.X_OK);
    // Also check existing child directories so replacing the release cannot
    // silently fall back to a different writable data location.
    for (const item of [config.environment, join(config.environment, 'sessions'), join(config.environment, 'sessions', '_analytics')]) {
      try {
        const physical = realpathSync(join(data, item));
        if (relative(data, physical) !== item || !statSync(physical).isDirectory())
          throw new Error('웹 데이터의 환경별 저장 경로는 일반 디렉터리여야 합니다.');
        accessSync(physical, constants.R_OK | constants.W_OK | constants.X_OK);
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  return { ...config, production, port, host, origin: origin.origin, secure, backendHost,
    assetDirectory: new URL(production ? './dist/' : './public/', import.meta.url),
    rateLimit: positiveInteger(env, 'WEB_API_LIMIT_PER_MINUTE', 120),
    creationLimit: positiveInteger(env, 'WEB_SESSION_LIMIT_PER_HOUR', 10) };
}

function isMainModule(entry) {
  if (!entry) return false;
  // Node can resolve the release symlink in import.meta.url but keep it in argv[1].
  try { return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url)); }
  catch (error) {
    // An importer invoked with --eval can have an ordinary argument here.
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    throw error;
  }
}

if (isMainModule(process.argv[1])) {
  const args = process.argv.slice(2);
  const check = args.length === 1 && args[0] === '--check';
  if (args.length && !check) throw new Error('Usage: node server.mjs [--check]');
  const config = launchConfig(process.env);
  const releases = runtimeReleases(config);
  if (check || config.production) {
    for (const [file] of assets.values()) {
      if (!readFileSync(new URL(file, config.assetDirectory)).length) throw new Error(`Empty web asset: ${file}`);
    }
    // Fail closed when the selected release or a retained replay release is invalid.
    await releases.load(config.defaultReleaseId);
    await releases.verifyAll();
  }
  if (check) {
    console.log(`배포 점검 통과 (${config.environment}, ${config.host}:${config.port}, holdout_overlap=not_checked)`);
  } else {
    const sessions = new WebSessions({ ...config, releases, synthetic: config.environment === 'synthetic',
      ...(config.userTestDeployment?{analytics:new OperationalIdentity()}:{} ) });
    const study = config.userTestDeployment ? new UserStudy({sessions,root:config.studyRoot,environment:config.environment}) : null;
    const server = createWebServer({ ...config, sessions, study });
    const prune = () => {
      try { cleanup({ root: sessions.root, apply: true }); sessions.analytics.cleanup({ apply: true });study?.cleanup(); }
      catch { console.error('보관 기한 정리 실패: 저장 경로 권한을 확인해 주세요.'); }
    };
    const retention = setInterval(prune, 3600000);
    retention.unref();
    server.on('close', () => clearInterval(retention));
    server.listen(config.port, config.host, () => {
      prune();
      console.log(`로그라이크 추천: ${config.origin} (${config.host}:${config.port}, ${config.environment})`);
    });
    for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => server.close());
  }
}
