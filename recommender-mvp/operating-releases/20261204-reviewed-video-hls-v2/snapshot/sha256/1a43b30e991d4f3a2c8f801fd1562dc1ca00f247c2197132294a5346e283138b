import {readFileSync} from 'node:fs';
import {CatalogReleases} from '../catalog-releases.mjs';
// Explicit operator opt-in; the production index and global default are unchanged.
export function runtimeReleases({userTestDeployment=process.env.WEB_USER_TEST==='1'}={}){
 return userTestDeployment?new CatalogReleases({read:url=>readFileSync(url.pathname.endsWith('/catalog-releases/index.json')?new URL('../feature-data-enrichment-2026-12-03/release-index.json',import.meta.url):url)}):new CatalogReleases();
}
