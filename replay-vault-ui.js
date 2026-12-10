const labels={hall:'All Time Best',weekly:'Weekly Best',top:'내 최고 5판',bookmarks:'계정 보관함'};
const publicTab=tab=>tab==='hall'||tab==='weekly';
const suits={S:'♠',H:'♥',D:'♦',C:'♣',N:'NT'},roles={declarer:'주공',friend:'프렌드',defender:'야당'};
const date=new Intl.DateTimeFormat('ko-KR',{year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
function integer(n) {
  return Number.isSafeInteger(n) || (typeof n==='string' && /^-?\d+$/.test(n)) ? BigInt(n) : null;
}
export function scoreLabel(n) {
  const i=integer(n);
  return i===null?'점수 미확인':(i>0n?'+':'')+i.toLocaleString('ko-KR')+'점';
}
export function hallBaseChipLabel(row) {
  const score=integer(row.score), n=row.misdealDoubles;
  if(score===null || !Number.isInteger(n) || n<0 || n>63)return '';
  const factor=1n << BigInt(n);
  if(score%factor!==0n)return '';
  const base=score/factor;
  return '딜미스 제외 '+(base>0n?'+':'')+base.toLocaleString('ko-KR')+'칩';
}
export function publicPlayerLabel(n) {return typeof n==='string' && n.trim()?n.trim().slice(0,32):'플레이어';}
export function hallWinners({winners,winnerIsAi,winnerIsTopScorer}) {
  if(!Array.isArray(winners))return [];
  // Older records can have human nicknames beginning with AI. Require seat metadata.
  const aligned=flags=>Array.isArray(flags) && flags.length===winners.length;
  const ai=aligned(winnerIsAi), top=aligned(winnerIsTopScorer);
  return winners.slice(0,5).map((value,i)=>({name:publicPlayerLabel(value),isAi:ai && winnerIsAi[i]===true,
    isTop:ai && winnerIsAi[i]===false && top && winnerIsTopScorer[i]===true}));
}
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;};
function btn(cls,label,onClick) {
  const n=el('button',cls,label);n.type='button';n.onclick=onClick;return n;
}
export function vaultDetails(row,{personal=true}={}) {
  return [
    personal?roles[row.role]:null,suits[row.suit] && Number.isInteger(row.target) ? suits[row.suit]+' '+row.target+' 공약':null,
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
  const used=el('p','vault-count');used.hidden=true;
  const status=el('p','replay-library-status');status.setAttribute('role','status');
  const list=el('ol','replay-library-entries'),footer=el('div','replay-library-bottom');
  const controls={};
  let tab=start in labels?start:'hall', ticket=0;
  const live=t=>d.open && active===d && getOwner()===owner && t===ticket;
  const safeText=e=>e?.name==='TimeoutError'?'기록 서버 응답이 늦어요. 다시 시도해 주세요.':
    e?.name==='TypeError'?'기록 서버 연결을 확인해 주세요.':e?.message || '기록을 불러오지 못했어요.';
  for(const [id,label] of Object.entries(labels)){
    controls[id]=btn('vault-tab',label,()=>{if(tab!==id){tab=id;load();}});
    if(id==='weekly')controls[id].title='이번 주 상위 10판 · 한국시간 월요일 0시 시작';
    nav.append(controls[id]);
  }
  function drawRows(rows,t){
    list.replaceChildren();
    rows.forEach((r,i)=>{
      const row=el('li','vault-row'),info=el('div','replay-library-info'),head=el('div','replay-library-row-head');
      if(tab!=='bookmarks')head.append(el('span','vault-place',(r.place??(i+1))+'위'));
      const shown=r.score;
      const score=el('strong',integer(shown)<0n?'replay-lost':'replay-won','실제 득점 '+scoreLabel(shown));
      const detail=publicTab(tab)?hallBaseChipLabel(r):'';
      if(detail){
        const stack=el('span','vault-score-stack');
        stack.append(score,el('small','vault-base-chips',detail));head.append(stack);
      }else head.append(score);
      const stamp=new Date(r.finishedAt);
      if(Number.isFinite(stamp.getTime())){const tm=el('time',null,date.format(stamp));tm.dateTime=stamp.toISOString();head.append(tm);}
      info.append(head);
      if(publicTab(tab)) {
        const winners=hallWinners(r),team=el('div','vault-winners');
        team.append(el('b','vault-winners-label','승리 팀'));
        if(winners.length) {
          const roster=el('ul','vault-roster');roster.setAttribute('role','list');roster.setAttribute('aria-label','승리한 플레이어');
          const topLabel=winners.filter(w=>w.isTop).length>1?'공동 최고 득점자':'최고 득점자';
          for(const winner of winners) {
            const chip=el('li',winner.isAi?'vault-winner-ai':winner.isTop?'vault-winner-top':null,winner.name);
            if(winner.isTop) {
              chip.title=topLabel;
              chip.append(el('span','vault-sr-only',' · '+topLabel));
            }
            roster.append(chip);
          }
          team.append(roster);
        } else team.append(el('span',null,'기록 없음'));
        info.append(team);
      }
      const details=el('div','replay-library-details');
      for(const label of vaultDetails(r,{personal:!publicTab(tab)})) details.append(el('span',null,label));
      if(integer(r.settledScore)!==null && integer(r.settledScore)!==integer(r.score))
        details.append(el('span','replay-library-tag','칩 정산 '+scoreLabel(r.settledScore).replace(/점$/,'칩')));
      info.append(details);row.append(info);const actions=el('div','vault-actions');row.append(actions);
      const watch=btn('plain-button',publicTab(tab)?'공개 복기':'복기',async()=>{
        if(!live(t))return;
        watch.disabled=true;status.textContent='복기 장면을 불러오는 중…';
        try {
          const record=publicTab(tab)?await vault.publicReplay(r.entryId):await vault.replay(owner,r.handId);
          if(live(t)){
            status.textContent='';
            onReview(!publicTab(tab) && integer(r.score)!==null
              ? {...record,personalScore:r.score,settledScore:r.settledScore} : record);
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
      if(live(t))await load(save?'계정 보관함에 저장했어요.':'계정 보관함에서 해제했어요.');
    }catch(e){if(live(t)){status.textContent=safeText(e);if(recover)recover();}}
    finally{button.disabled=false;}
  }
  async function load(success=''){
    if(!d.open || active!==d || getOwner()!==owner)return;
    const t=++ticket;
    list.replaceChildren();footer.replaceChildren();used.hidden=true;
    for(const [id,b] of Object.entries(controls))b.setAttribute('aria-pressed',String(tab===id));
    list.setAttribute('aria-label',tab==='weekly'?'주간 상위 10판':tab==='hall'?'전체 상위 10판':labels[tab]);
    if(!publicTab(tab)&&!owner){
      status.textContent='내 기록을 보려면 로그인해 주세요.';
      footer.append(btn('plain-button','로그인',()=>{if(live(t)){d.close();onLogin();}}));return;
    }
    status.textContent='기록을 불러오는 중…';
    try{
      let rows;
      if(publicTab(tab)){const result=await vault.hall(tab==='weekly'?'weekly':'all');if(!live(t))return;rows=result.rows.slice(0,10);}
      else {const result=await vault.mine(owner);if(!live(t))return;rows=tab==='top'?result.top:result.bookmarks;
        if(tab==='bookmarks' && Number.isInteger(result.bookmarkLimit)){used.textContent=rows.length+' / '+result.bookmarkLimit+'판';used.hidden=false;}}
      drawRows(rows,t);
      status.textContent=success || (rows.length?'':tab==='weekly'?'이번 주에는 아직 등록된 기록이 없어요.':tab==='hall'?'아직 등록된 최고 기록이 없어요.':tab==='top'?'아직 기록된 최고 득점이 없어요.':'아직 보관한 판이 없어요. 내 리플레이 목록에서 원하는 판의 ‘계정에 보관’을 누르세요.');
    }catch(e){if(live(t)){
      status.textContent=safeText(e);
      footer.append(btn('plain-button','다시 시도',()=>load()));
    }}
  }
  main.append(close,title,nav,used,status,list,footer);d.append(main);
  d.addEventListener('close',()=>{if(active===d)active=null;d.remove();},{once:true});
  document.body.append(d);d.showModal();load();
  return d;
}
