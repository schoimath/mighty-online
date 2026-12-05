const labels={hall:'전체 순위',top:'내 최고 5판',bookmarks:'계정 보관함'};
const suits={S:'♠',H:'♥',D:'♦',C:'♣',N:'NT'},roles={declarer:'주공',friend:'프렌드',defender:'야당'};
const date=new Intl.DateTimeFormat('ko-KR',{year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
function integer(n) {
  return Number.isSafeInteger(n) || (typeof n==='string' && /^-?\d+$/.test(n)) ? BigInt(n) : null;
}
export function scoreLabel(n) {
  const i=integer(n);
  return i===null?'점수 미확인':(i>0n?'+':'')+i.toLocaleString('ko-KR')+'점';
}
export function publicPlayerLabel(n) {return typeof n==='string' && n.trim()?n.trim().slice(0,32):'플레이어';}
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;};
function btn(cls,label,onClick) {
  const n=el('button',cls,label);n.type='button';n.onclick=onClick;return n;
}
export function vaultDetails(row) {
  return [
    roles[row.role],suits[row.suit] && Number.isInteger(row.target) ? suits[row.suit]+' '+row.target+' 공약':null,
    row.noFriend?'노프':null,row.run?'런':row.backrun?'빽런':null,
    Number.isInteger(row.points)?'여당 '+row.points+'점':null,
    Number.isInteger(row.humanCount)?'사람 '+row.humanCount+' · AI '+(5-row.humanCount):null
  ].filter(Boolean);
}
let active=null;
export function closeReplayVault(){
  if(active){const d=active;active=null;if(d.open)d.close();d.remove();}
}
export function openReplayVault({vault,getOwner,onReview,onLogin,start='hall'}) {
  closeReplayVault();
  const owner=getOwner(), d=el('dialog','modal replay-library replay-vault');active=d;
  d.setAttribute('aria-labelledby','replay-vault-title');
  const main=el('div','modal-inner'), close=btn('close-icon','×',()=>d.close());close.setAttribute('aria-label','닫기');
  const title=el('h2',null,'명예의 전당');title.id='replay-vault-title';
  const nav=el('nav','vault-tabs');nav.setAttribute('aria-label','기록 목록');
  const intro=el('p','replay-library-intro'), heading=el('h3','vault-heading');
  const status=el('p','replay-library-status');status.setAttribute('role','status');
  const list=el('ol','replay-library-entries'),footer=el('div','replay-library-bottom');
  const controls={}, pages=[];
  let tab=start in labels?start:'hall', ticket=0,more=false,count=0,limit=null;
  const live=t=>d.open && active===d && getOwner()===owner && t===ticket;
  const safeText=e=>e?.name==='TimeoutError'?'기록 서버 응답이 늦어요. 다시 시도해 주세요.':
    e?.name==='TypeError'?'기록 서버 연결을 확인해 주세요.':e?.message || '기록을 불러오지 못했어요.';
  for(const [id,label] of Object.entries(labels)){
    controls[id]=btn('vault-tab',label,()=>{if(tab!==id){tab=id;load();}});
    nav.append(controls[id]);
  }
  function drawRows(rows,t){
    list.replaceChildren();
    rows.forEach((r,i)=>{
      const row=el('li','vault-row'),info=el('div','replay-library-info'),head=el('div','replay-library-row-head');
      if(tab!=='bookmarks')head.append(el('span','vault-place',(r.place??(i+1))+'위'));
      const shown=tab==='bookmarks'?r.settledScore:r.score;
      head.append(el('strong',integer(shown)<0n?'replay-lost':'replay-won',scoreLabel(shown)));
      if(tab==='hall')head.append(el('b','vault-player',publicPlayerLabel(r.nickname)));
      const stamp=new Date(r.finishedAt);
      if(Number.isFinite(stamp.getTime())){const tm=el('time',null,date.format(stamp));tm.dateTime=stamp.toISOString();head.append(tm);}
      const details=el('div','replay-library-details');
      for(const label of vaultDetails(r)) details.append(el('span',null,label));
      if(tab!=='bookmarks' && integer(r.settledScore)!==null && integer(r.settledScore)!==integer(r.score))
        details.append(el('span','replay-library-tag','실제 정산 '+scoreLabel(r.settledScore)));
      info.append(head,details);row.append(info);const actions=el('div','vault-actions');row.append(actions);
      const watch=btn('plain-button',tab==='hall'?'공개 복기':'복기',async()=>{
        if(!live(t))return;
        watch.disabled=true;status.textContent='복기 장면을 불러오는 중…';
        try {
          const record=tab==='hall'?await vault.publicReplay(r.entryId):await vault.replay(owner,r.handId);
          if(live(t)){
            status.textContent='';
            onReview(tab!=='hall' && integer(r.settledScore)!==null ? {...record,settledScore:r.settledScore} : record);
          }
        }catch(e){if(live(t))status.textContent=safeText(e);}
        finally{watch.disabled=false;}
      });
      actions.append(watch);
      if(tab==='top' && !r.bookmarked)actions.append(btn('plain-button','계정에 보관',e=>changeBookmark(e.currentTarget,r,true,t)));
      else if(tab==='top')actions.append(el('span','replay-library-tag','보관 중'));
      if(tab==='bookmarks'){
        const remove=btn('replay-library-delete','보관 해제',()=>{
          if(!live(t))return;
          remove.disabled=true;const panel=el('div','replay-library-confirm');
          const cancel=btn('plain-button','취소',()=>{panel.remove();remove.disabled=false;remove.focus();});
          const yes=btn('replay-library-delete','해제',e=>changeBookmark(e.currentTarget,r,false,t,()=>{panel.remove();remove.disabled=false;}));
          panel.append(el('strong',null,'이 판을 계정 보관함에서 뺄까요?'),cancel,yes);row.append(panel);cancel.focus();
        });
        actions.append(remove);
      }
      list.append(row);
    });
  }
  async function changeBookmark(button,r,save,t,recover){
    if(!live(t))return;
    button.disabled=true;
    try{await (save?vault.bookmark(owner,r.handId):vault.remove(owner,r.handId));
      if(live(t))await load(false,save?'계정 보관함에 저장했어요.':'계정 보관함에서 해제했어요.');
    }catch(e){if(live(t)){status.textContent=safeText(e);if(recover)recover();}}
    finally{button.disabled=false;}
  }
  function emptyFooter(){footer.replaceChildren();}
  async function load(append=false,success=''){
    if(!d.open || active!==d || getOwner()!==owner)return;
    const t=++ticket;
    if(!append){pages.length=0;count=0;more=false;list.replaceChildren();}
    else for(const b of list.querySelectorAll('button'))b.disabled=true;
    emptyFooter();
    for(const [id,b] of Object.entries(controls))b.setAttribute('aria-pressed',String(tab===id));
    heading.textContent=labels[tab];
    intro.textContent=tab==='hall'?'계정별 최고 5판을 모았습니다. 딜미스 추가 배수는 순위에서 제외합니다. 공개 복기는 관전자 시점이며, 결과에서 승리 팀의 닉네임만 공개합니다. AI 이름은 처음부터 표시해요.':
      tab==='top'?'내가 직접 참가해 양수로 정산한 정식 대국 중 최고 5판이 자동으로 남습니다. 여기서는 내 자리 시점으로 복기할 수 있어요. 순위에서 밀려나도 보고 싶은 판은 계정에 보관하세요.':
      '나만 볼 수 있는 보관함입니다. 다른 기기에서도 같은 계정으로 로그인하면 내 자리에서 보인 패를 복기할 수 있어요.';
    if(tab!=='hall'&&!owner){
      status.textContent='내 기록을 보려면 로그인해 주세요.';
      footer.append(btn('plain-button','로그인',()=>{if(live(t)){d.close();onLogin();}}));return;
    }
    status.textContent='기록을 불러오는 중…';
    try{
      let rows;
      if(tab==='hall'){const result=await vault.hall(pages.length);if(!live(t))return;pages.push(...result.rows);more=result.more && result.rows.length>0;rows=pages;}
      else {const result=await vault.mine(owner);if(!live(t))return;rows=tab==='top'?result.top:result.bookmarks;count=result.bookmarks.length;limit=result.bookmarkLimit;}
      drawRows(rows,t);
      if(tab==='bookmarks'&&Number.isInteger(limit))heading.textContent=labels.bookmarks+' · '+count+' / '+limit+'판';
      status.textContent=success || (rows.length?'':tab==='hall'?'아직 등록된 최고 기록이 없어요.':tab==='top'?'아직 기록된 최고 득점이 없어요.':'아직 보관한 판이 없어요. 내 리플레이 목록에서 원하는 판의 ‘계정에 보관’을 누르세요.');
      if(tab==='hall'&&more)footer.append(btn('plain-button','다음 기록 더 보기',()=>load(true)));
    }catch(e){if(live(t)){
      status.textContent=safeText(e);
      if(append)drawRows(pages,t);
      footer.append(btn('plain-button','다시 시도',()=>load(append)));
    }}
  }
  main.append(close,title,nav,heading,intro,status,list,footer);d.append(main);
  d.addEventListener('close',()=>{if(active===d)active=null;d.remove();},{once:true});
  document.body.append(d);d.showModal();load();
  return d;
}
