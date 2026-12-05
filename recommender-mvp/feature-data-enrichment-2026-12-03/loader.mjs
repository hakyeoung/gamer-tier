import {readFileSync} from 'node:fs';
import {CatalogReleases} from '../catalog-releases.mjs';
export const newId='development-thirty-enriched-v1',oldId='development-thirty-stage-three-v1';
export const loader=()=>new CatalogReleases({read:url=>readFileSync(url.pathname.endsWith('/catalog-releases/index.json')?new URL('release-index.json',import.meta.url):url)});
export const loadNew=()=>loader().load(newId);
export const loadOld=()=>loader().load(oldId);
