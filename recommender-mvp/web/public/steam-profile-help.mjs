// Input guidance only. Does not read/write the account input or call an API.
const ASSET='/help/steam-profile-address-copy-redacted.png';
export function createSteamProfileHelp(){
 if(!document.querySelector('link[data-steam-profile-help]')){const css=document.createElement('link');css.rel='stylesheet';css.href='/steam-profile-help.css';css.dataset.steamProfileHelp='';document.head.append(css);}
 const root=document.createElement('div');root.className='steam-profile-help';
 const toggle=document.createElement('button');toggle.type='button';toggle.className='button secondary steam-profile-help-toggle';toggle.textContent='프로필 주소 찾는 방법';toggle.setAttribute('aria-expanded','false');toggle.setAttribute('aria-controls','steam-profile-help-panel');
 const panel=document.createElement('section');panel.id='steam-profile-help-panel';panel.className='steam-profile-help-panel';panel.hidden=true;panel.setAttribute('aria-label','Steam 앱에서 프로필 주소 복사하기');
 const heading=document.createElement('h3');heading.textContent='한 번 클릭하면 주소가 자동으로 복사돼요';
 const steps=document.createElement('ol');for(const text of ['Steam 앱에서 자신의 프로필을 엽니다.','상단 주소 표시줄을 한 번 클릭합니다. 주소가 자동으로 복사됩니다.','복사된 주소를 위 입력란에 붙여넣습니다.']){const item=document.createElement('li');item.textContent=text;steps.append(item);}
 const note=document.createElement('p');note.className='steam-profile-help-note';note.textContent='별도로 복사 메뉴를 선택하거나 Ctrl+C를 누를 필요가 없습니다.';
 const figure=document.createElement('figure'),zoom=document.createElement('a');zoom.href=ASSET;zoom.target='_blank';zoom.rel='noopener noreferrer';zoom.setAttribute('aria-label','프로필 주소 복사 안내 이미지 크게 보기 (새 탭)');
 const caption=document.createElement('figcaption');caption.textContent='이미지를 누르면 새 탭에서 크게 볼 수 있습니다. 모바일에서는 손가락으로 확대해 보세요.';figure.append(zoom,caption);panel.append(heading,steps,note,figure);
 let loaded=false;toggle.addEventListener('click',()=>{const open=panel.hidden;panel.hidden=!open;toggle.setAttribute('aria-expanded',String(open));if(open&&!loaded){const img=document.createElement('img');img.src=ASSET;img.width=1448;img.height=1086;img.decoding='async';img.alt='Steam 앱의 내 프로필에서 상단 주소 표시줄을 한 번 클릭하면 주소가 자동 복사되는 안내. 개인 프로필 정보는 가려져 있습니다.';zoom.append(img);loaded=true;}});
 root.append(toggle,panel);return root;
}
