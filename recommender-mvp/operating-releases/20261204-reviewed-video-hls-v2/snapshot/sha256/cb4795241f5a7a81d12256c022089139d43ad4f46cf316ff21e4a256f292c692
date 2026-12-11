import { resolve, join } from 'node:path';
import { DEFAULT_RELEASE_ID } from '../catalog-releases.mjs';

// Classification is exclusively a server/operator decision; never read request data.
export function webConfig(env = process.env) {
  const environment = env.WEB_ANALYTICS_ENV ?? (env.NODE_ENV === 'production' ? 'production' : 'development');
  if (!['development', 'synthetic', 'production'].includes(environment)) throw new Error('Invalid WEB_ANALYTICS_ENV');
  if (environment === 'production' && env.NODE_ENV !== 'production') throw new Error('Production statistics require NODE_ENV=production');
  const root = resolve(env.WEB_DATA_ROOT ?? 'local/web-data');
  const userTestDeployment = env.WEB_USER_TEST === '1';
  if (userTestDeployment && env.WEB_DEFAULT_RELEASE !== 'development-thirty-enriched-v1')
    throw new Error('WEB_USER_TEST requires explicit WEB_DEFAULT_RELEASE=development-thirty-enriched-v1');
  return { environment, root: join(root, environment, 'sessions'), analyticsRoot: join(root, environment, 'sessions', '_analytics'),
    userTestDeployment, studyRoot: join(root, environment, 'user-study'),
    defaultReleaseId: env.WEB_DEFAULT_RELEASE ?? DEFAULT_RELEASE_ID };
}
