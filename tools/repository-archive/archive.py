"""Private local archive, verification, selective no-overwrite restore and guarded cleanup.

Only metadata/hashes are printed. CSV and media payloads are never decoded.
"""
from pathlib import Path,PurePosixPath
import argparse,collections,gzip,hashlib,json,os,re,shutil,subprocess,sys,uuid
ROOT=Path(__file__).resolve().parents[2];DOC=ROOT/'docs/repository-cleanup-2026-12-05'
def digest(p):
 h=hashlib.sha256()
 with open(p,'rb') as f:
  for b in iter(lambda:f.read(1024*1024),b''):h.update(b)
 return h.hexdigest()
def valid(p):
 return isinstance(p,str) and p and '\\' not in p and ':' not in p and not p.startswith('/') and all(x not in {'','..','.'} for x in p.split('/')) and not p.startswith(('.git/','roguelike-dataset/data/','roguelike-dataset/data-store/','roguelike-dataset/snapshots/','feature-extraction-experiment/data/','feature-extraction-experiment/manual/','review-inputs/'))
def no_links(path):
 path=Path(native(os.path.abspath(path)));parts=list(path.parents)[::-1]+[path]
 for p in parts:
  if p.exists() or p.is_symlink():
   if p.is_symlink() or (hasattr(p,'is_junction') and p.is_junction()):raise RuntimeError('Link/junction path rejected')
 if os.path.normcase(os.path.realpath(path))!=os.path.normcase(str(path)):raise RuntimeError('Indirect path rejected')
 return path
def inside(root,p):
 if not valid(p):raise RuntimeError('Unsafe relative path')
 root=no_links(root);q=no_links(root.joinpath(*PurePosixPath(p).parts))
 if not q.is_relative_to(root):raise RuntimeError('Path escaped its declared root')
 return q
def native(path):
 value=str(Path(path).absolute())
 if os.name=='nt' and not value.startswith('\\\\?\\'):
  return '\\\\?\\UNC\\'+value[2:] if value.startswith('\\\\') else '\\\\?\\'+value
 return value
if os.name=='nt':
 ROOT=Path(native(ROOT));DOC=ROOT/'docs/repository-cleanup-2026-12-05'
def load(archive):
 archive=no_links(archive);m=json.loads((archive/'manifests/catalog.json').read_text('utf8'))
 lock=json.loads((archive/'manifests/catalog.lock.json').read_text('utf8'))
 if digest(archive/'manifests/catalog.json')!=lock['sha256']:raise RuntimeError('Archive catalog hash mismatch')
 for e in m['entries']:
  if not valid(e['original_relative_path']) or not valid(e['archive_relative_path']):raise RuntimeError('Unsafe catalog path')
 return m
def verify(archive,entries):
 seen=set()
 for e in entries:
  p=inside(archive,e['archive_relative_path'])
  if p not in seen:
   if not p.is_file() or digest(p)!=e['compressed_sha256']:raise RuntimeError('Missing/corrupt archive payload: '+e['archive_relative_path'])
   seen.add(p)
 return len(seen)
def restore(archive,target,entries):
 target=no_links(target);verify(archive,entries)
 targets=[];already=[]
 for e in entries:
  out=inside(target,e['original_relative_path'])
  if out.exists():
   if not out.is_file() or out.stat().st_size!=e['original_size'] or digest(out)!=e['original_sha256']:raise RuntimeError('Existing different file; restore aborted: '+e['original_relative_path'])
   already.append(e);continue
  targets.append((e,out))
 for e,out in targets:
  out.parent.mkdir(parents=True,exist_ok=True);no_links(out.parent)
  temp=out.with_name('.restore-'+uuid.uuid4().hex);payload=inside(archive,e['archive_relative_path']);h=hashlib.sha256();size=0
  source=gzip.open(payload,'rb') if e['restore_mode']=='gunzip' else open(payload,'rb')
  try:
   with source,open(temp,'xb') as dest:
    for b in iter(lambda:source.read(1024*1024),b''):
     size+=len(b)
     if size>e['original_size']:raise RuntimeError('Expanded payload exceeded declared size')
     h.update(b);dest.write(b)
   if size!=e['original_size'] or h.hexdigest()!=e['original_sha256']:raise RuntimeError('Restored content SHA256 mismatch')
   # Hard link publication is atomic and cannot replace an existing file on Windows or POSIX.
   os.link(native(temp),native(out),follow_symlinks=False);temp.unlink()
  except BaseException:
   if temp.exists():temp.unlink()  # Only the newly-created restore scratch file.
   raise
 return {'restored':len(targets),'already_identical':len(already),'verified_files':len(entries),'all_original_sha256_match':True}

def collect_candidates():
 plan=json.loads((DOC/'candidate-plan.json').read_text('utf8'));before=json.loads((DOC/'before.json').read_text('utf8'))
 protected=json.loads((ROOT/'recommender-mvp/operating-releases/protected-files.json').read_text('utf8'));ps={x['path'] for x in protected['files']};tracked=set(subprocess.check_output(['git','ls-files','-z'],cwd=ROOT).decode().split('\0'))
 linked=set(plan['direct_markdown_link_targets']);candidates={}
 def add(p,group,category,purpose,remove=True):
  if not valid(p) or p in candidates:return
  q=inside(ROOT,p)
  if not q.is_file():return
  locked=p in ps or p in tracked or p.startswith(('recommender-mvp/operating-releases/','docs/repository-audit-2026-12-05/','local/operating-private-inputs/')) or any(p==x['path'] or p.startswith(x['path']+'/') for x in protected['retained_releases'])
  candidates[p]={'path':p,'group':group,'category':category,'purpose':purpose,'protected':p in ps,'tracked':p in tracked,'remove_after_verification':remove and not locked,'hold_reason':'protected/tracked/current-source' if locked else None}
 for x in plan['large_results']:add(x['path'],'experiment-'+x['path'].split('/')[1],'experiments','original fixed experiment output; restore before summary/replay that reads it')
 for x in plan['steam_csv']:add(x['path'],'steam-source-data','datasets','historical Steam CSV; byte-only private preservation')
 # Known stage1-generated workspaces only. No arbitrary local directory sweep.
 generated=['local/operating-preservation-stage1-initial-20261205','local/operating-preservation-20261205-bLfuce','local/operating-preservation-20261205-pZoOdO']
 for prefix in generated:
  for p in before['metadata']:
   if p.startswith(prefix+'/'):add(p,'stage1-generated-workspaces','releases','stage1 generated package/workspace/synthetic evidence; unique proofs retained in archive')
 # Unreferenced, nonprotected evidence bytes. Preserve all explicitly linked report images.
 for p in before['metadata']:
  image=p.lower().endswith(('.png','.jpg','.jpeg','.webp'))
  video=p.lower().endswith('.mp4')
  evidence=('/browser/' in p or '/evidence/' in p or p.startswith(('local/staged-budget-qa-','local/staged-budget-qa-final-')))
  if p.startswith('recommender-mvp/') and (video or image and evidence):
   group='media-review-evidence' if video or '/evidence/' in p else 'browser-review-evidence';category='media-evidence' if group.startswith('media') else 'browser-evidence'
   add(p,group,category,'original video/frame/browser review artifact; redistribution unconfirmed',remove=p not in linked)
 # Keep remaining old release clones: lack of an observed reference is not proof of dispensability.
 return list(candidates.values())

def create(archive):
 archive=no_links(archive)
 if (archive/'manifests/catalog.json').exists():raise RuntimeError('Existing catalog is never overwritten')
 prepared=archive/'manifests/prepared-entries.json'
 candidates=collect_candidates();by_path={x['path']:x for x in candidates};entries=[];tempdir=archive/'manifests/scratch';tempdir.mkdir(exist_ok=True)
 compressed_cache={}
 def publish(temp,category):
  h=digest(temp);rel=category+'/sha256/'+h+'.blob';out=inside(archive,rel);out.parent.mkdir(parents=True,exist_ok=True)
  if out.exists():
   if digest(out)!=h:raise RuntimeError('Existing content address corrupted')
   temp.unlink()
  else:os.rename(temp,out)
  return rel,h,out.stat().st_size
 for i,c in enumerate(candidates if not prepared.exists() else []):
  p=c['path'];source=inside(ROOT,p);size=source.stat().st_size;original=digest(source);category=c['category'];reused=False
  # Reuse the exact approved gzip bytes, and map the original .gz path to the same payload.
  pair=source.with_name(source.name+'.gz') if not p.endswith('.gz') else None
  if pair and pair.is_file() and pair.relative_to(ROOT).as_posix() in by_path and category=='experiments':
   h=hashlib.sha256();n=0
   with gzip.open(pair,'rb') as f:
    for b in iter(lambda:f.read(1024*1024),b''):h.update(b);n+=len(b)
   if n!=size or h.hexdigest()!=original:raise RuntimeError('Existing gzip differs from original')
   temp=tempdir/(uuid.uuid4().hex+'.partial');shutil.copyfile(pair,temp);rel,compressed,csize=publish(temp,category);mode='gunzip';fmt='gzip';reused=True
   compressed_cache[(category,digest(pair))]=(rel,compressed,csize)
  elif (category,original) in compressed_cache:
   rel,compressed,csize=compressed_cache[(category,original)];mode='copy';fmt='gzip';reused=True
  else:
   store=p.lower().endswith(('.gz','.tgz','.xz','.whl','.zip','.png','.jpg','.jpeg','.webp','.mp4','.pyd','.dll'))
   key=(category,original,'stored' if store else 'gzip')
   if key in compressed_cache:rel,compressed,csize=compressed_cache[key]
   else:
    temp=tempdir/(uuid.uuid4().hex+'.partial')
    if store:shutil.copyfile(source,temp)
    else:
     with open(source,'rb') as src,open(temp,'xb') as dst,gzip.GzipFile(fileobj=dst,mode='wb',filename='',mtime=0,compresslevel=6) as z:
      shutil.copyfileobj(src,z,1024*1024)
    rel,compressed,csize=publish(temp,category);compressed_cache[key]=(rel,compressed,csize)
   mode='copy' if store else 'gunzip';fmt='stored' if store else 'gzip'
  if digest(source)!=original:raise RuntimeError('Original changed during archive')
  entries.append({**{k:v for k,v in c.items() if k!='path'},'original_relative_path':p,'archive_relative_path':rel,'original_size':size,'original_sha256':original,'compressed_size':csize,'compressed_sha256':compressed,'compression_format':fmt,'restore_mode':mode,'existing_gzip_reused':reused,'public_status':'private; publication not approved','restore_method':'python tools/repository-archive/archive.py --archive <archive-root> restore --group '+c['group']+' --target <project-or-empty-workspace>','restore_verification':None})
  if (i+1)%100==0:print('Archived metadata items '+str(i+1)+'/'+str(len(candidates)),flush=True)
 if prepared.exists():entries=json.loads(prepared.read_text('utf8'))
 else:
  with open(prepared,'x',encoding='utf8') as f:json.dump(entries,f,ensure_ascii=False,indent=2)
 # Verify all logical paths in a fresh workspace, including both original/gzip forms.
 restore_root=archive/'restore-verification';restore_root.mkdir(exist_ok=True)
 for e in entries:e['restore_verification']={'verified':True,'result':'byte-identical empty-workspace restore'}
 result=restore(archive,restore_root,entries)
 for e in entries:
  q=inside(restore_root,e['original_relative_path'])
  if q.stat().st_size!=e['original_size'] or digest(q)!=e['original_sha256']:raise RuntimeError('Restore verification failed')
 catalog={'format':'repository-archive/1','holdout_overlap':'not_checked','privacy':'Restricted local archive; no cloud upload','groups':sorted({x['group'] for x in entries}),'entries':entries,'restore_validation':result}
 catalog_path=archive/'manifests/catalog.json'
 with open(catalog_path,'x',encoding='utf8') as f:json.dump(catalog,f,ensure_ascii=False,indent=2)
 with open(archive/'manifests/catalog.lock.json','x',encoding='utf8') as f:json.dump({'sha256':digest(catalog_path)},f,indent=2)
 with open(DOC/'archive-catalog.json','x',encoding='utf8') as f:json.dump(catalog,f,ensure_ascii=False,indent=2)
 print(json.dumps({'logical_files':len(entries),'unique_blobs':len({e['archive_relative_path'] for e in entries}),'restoration':result,'removable_files':sum(e['remove_after_verification'] for e in entries),'removable_bytes':sum(e['original_size'] for e in entries if e['remove_after_verification'])}),flush=True)

def remove_verified(archive):
 m=load(archive);verify(archive,m['entries']);ps={x['path'] for x in json.loads((ROOT/'recommender-mvp/operating-releases/protected-files.json').read_text('utf8'))['files']};tracked=set(subprocess.check_output(['git','ls-files','-z'],cwd=ROOT).decode().split('\0'));rows=[]
 if not m.get('dependency_review_completed'):raise RuntimeError('Final dependency review is required before original removal')
 # All preconditions are checked BEFORE removing the first original.
 selected=[e for e in m['entries'] if e['remove_after_verification']]
 for e in selected:
  p=e['original_relative_path']
  if p in ps or p in tracked or not e['restore_verification']['verified']:raise RuntimeError('Protected/tracked/unverified original selected')
  source=inside(ROOT,p);restored=inside(archive/'restore-verification',p)
  if not source.is_file() or source.stat().st_size!=e['original_size'] or digest(source)!=e['original_sha256']:raise RuntimeError('Original changed; deletion denied')
  if not restored.is_file() or digest(restored)!=e['original_sha256']:raise RuntimeError('Verified restore missing; deletion denied')
 for e in selected:
  source=inside(ROOT,e['original_relative_path']);source.unlink() # exact verified file only; no recursive delete
  rows.append({'path':e['original_relative_path'],'bytes':e['original_size'],'sha256':e['original_sha256'],'group':e['group']})
 with open(DOC/'removed-archived-originals.json','x',encoding='utf8') as f:json.dump(rows,f,ensure_ascii=False,indent=2)
 print(json.dumps({'removed_verified_files':len(rows),'logical_bytes_removed_from_project':sum(x['bytes'] for x in rows)}))

if __name__=='__main__':
 parser=argparse.ArgumentParser();parser.add_argument('--archive',required=True,type=Path);sub=parser.add_subparsers(dest='action',required=True)
 for action in ['create','list','verify','remove-verified']:sub.add_parser(action)
 p=sub.add_parser('restore');p.add_argument('--group',action='append');p.add_argument('--target',required=True,type=Path)
 a=parser.parse_args()
 if a.action=='create':create(a.archive)
 elif a.action=='remove-verified':remove_verified(a.archive)
 else:
  m=load(a.archive)
  if a.action=='list':print(json.dumps([{'group':g,'files':sum(e['group']==g for e in m['entries'])} for g in m['groups']],ensure_ascii=False,indent=2))
  elif a.action=='verify':print(json.dumps({'verified_unique_blobs':verify(a.archive,m['entries']),'logical_files':len(m['entries']),'passed':True}))
  else:
   groups=set(a.group or m['groups'])
   if not groups.issubset(m['groups']):raise SystemExit('Unknown restore group')
   print(json.dumps(restore(a.archive,a.target,[e for e in m['entries'] if e['group'] in groups]),ensure_ascii=False))
