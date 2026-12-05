// Only the projections received by this device go in this independent database.
// Account IDs are part of the database key, never added to the replay body.
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const accountKey = value => typeof value === 'string' && uuid.test(value) ? value.toLowerCase() : null;
const validSeat = seat => Number.isInteger(seat) && seat >= 0 && seat < 5;
const copy = x => x == null ? x : structuredClone(x);
const entryKey = (hand,seat) => hand + '/' + seat;
const newer = (a,b) => !b || (a.complete !== b.complete ? a.complete :
  a.revision !== b.revision ? a.revision > b.revision :
  a.partial !== b.partial ? !a.partial : a.stepCount > b.stepCount);

// Reads for the picker only fetch small summaries. The potentially much larger
// turn history is read only when resuming a hand or opening its replay.
export function indexedReplayStore(factory, dbName = 'mighty-personal-replays') {
  if (factory === undefined) {
    try { factory = globalThis.indexedDB; } catch { /* Storage can be disabled by the browser. */ }
  }
  let opening;
  function open() {
    if (!opening) opening = new Promise((resolve,reject) => {
      if (!factory) { reject(new Error('기기 저장 공간을 사용할 수 없습니다.')); return; }
      const request = factory.open(dbName,1);
      request.onupgradeneeded = () => {
        const db = request.result;
        const heads=db.createObjectStore('heads',{keyPath:['owner','handId','seat']});
        heads.createIndex('byOwner','owner');
        heads.createIndex('byDraftOwner','draftOwner');
        db.createObjectStore('bodies');
      };
      let blocked = false;
      request.onblocked = () => { blocked = true; reject(new Error('다른 탭이 저장 공간을 사용 중입니다.')); };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        if (blocked) { db.close(); return; }
        db.onversionchange = () => { db.close(); opening = null; };
        resolve(db);
      };
    }).catch(e => { opening = null; throw e; });
    return opening;
  }
  async function transaction(mode, run) {
    const db = await open();
    return new Promise((resolve,reject) => {
      const tx = db.transaction(['heads','bodies'],mode), heads = tx.objectStore('heads'), bodies = tx.objectStore('bodies');
      let result;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error || new Error('기기 저장을 끝내지 못했습니다.'));
      run(heads,bodies,value => { result = value; });
    });
  }
  return {
    list:owner => transaction('readonly',(heads,_,done) => {
      const r = heads.index('byOwner').getAll(owner);
      r.onsuccess = () => done(r.result.map(({owner:unused,draftOwner:alsoUnused,...head}) => head));
    }),
    get:(owner,hand,seat) => transaction('readonly',(_,bodies,done) => {
      const r = bodies.get([owner,hand,seat]); r.onsuccess = () => done(r.result ?? null);
    }),
    put:(owner,head,body) => transaction('readwrite',(heads,bodies) => {
      const k = [owner,head.handId,head.seat], read = heads.get(k);
      read.onsuccess = () => {
        if (!newer(head,read.result)) return;
        heads.put({...head,owner,...(head.complete ? {} : {draftOwner:owner})});
        bodies.put(body,k);
        // Repeated readings replace a single draft. Only prune abandoned drafts,
        // and only when a brand-new hand is first observed.
        if (!read.result && !head.complete) {
          const request = heads.index('byDraftOwner').getAll(owner);
          request.onsuccess = () => {
            const oldDrafts = request.result.sort((a,b) => b.updatedAt - a.updatedAt).slice(8);
            for (const row of oldDrafts) {
              const key = [owner,row.handId,row.seat]; heads.delete(key); bodies.delete(key);
            }
          };
        }
      };
    }),
    remove:(owner,hand,seat) => transaction('readwrite',(heads,bodies) => {
      const key = [owner,hand,seat]; heads.delete(key); bodies.delete(key);
    }),
    clear:owner => transaction('readwrite',(heads,bodies) => {
      const req = heads.index('byOwner').openKeyCursor(owner);
      req.onsuccess = () => {
        const cur=req.result;
        if (cur) { heads.delete(cur.primaryKey); bodies.delete(cur.primaryKey); cur.continue(); }
      };
    })
  };
}

function describe(record) {
  if (record?.kind !== 'official-personal' || record.format !== 1 || !accountKey(record.handId) ||
      !validSeat(record.seat) || !Number.isFinite(record.updatedAt) || !Number.isSafeInteger(record.revision) ||
      !['recording','complete'].includes(record.status) || !Array.isArray(record.steps) || !record.steps.length) return null;
  const last = record.steps.at(-1), result = last.result, bid = last.bid;
  const complete = record.status === 'complete' && last.event?.type === 'result' && last.phase === 'result' && !!result;
  const onDeclarerSide = result && (record.seat === result.declarer || record.seat === result.friend);
  const personalWon = complete ? (onDeclarerSide ? !!result.won : !result.won) : null;
  return {handId:record.handId.toLowerCase(),seat:record.seat,complete,partial:!!record.partial,
    revision:record.revision,stepCount:record.steps.length,updatedAt:record.updatedAt,firstSeen:record.firstSeen,
    suit:bid?.suit ?? null,target:bid?.points ?? result?.target ?? null,points:result?.points ?? null,won:personalWon};
}

export function createLocalReplayLibrary({store = indexedReplayStore()} = {}) {
  // This map contains only writes that the browser refused to persist.
  const temporary = new Map();
  let lastListFailed = false;
  function transient(owner) {
    if (!temporary.has(owner)) temporary.set(owner,new Map());
    return temporary.get(owner);
  }
  async function get(account,hand,seat) {
    const owner=accountKey(account);
    if (!owner || !accountKey(hand) || !validSeat(seat)) return null;
    hand=hand.toLowerCase();
    const inTab=temporary.get(owner)?.get(entryKey(hand,seat));
    let disk;
    try { disk=await store.get(owner,hand,seat); } catch {}
    return copy(inTab && newer(inTab.head,describe(disk)) ? inTab.body : disk ?? inTab?.body ?? null);
  }
  return {
    get,
    storageUnavailable:() => lastListFailed,
    async list(account) {
      const owner=accountKey(account);
      if (!owner) return [];
      let disk = [];
      try { disk=await store.list(owner); lastListFailed=false; } catch { lastListFailed=true; }
      const all = new Map(disk.map(head => [entryKey(head.handId,head.seat),head]));
      for (const [k,{head}] of temporary.get(owner) ?? []) {
        if (newer(head,all.get(k))) all.set(k,{...head,temporary:true});
      }
      return [...all.values()].filter(h=>h.complete).sort((a,b)=>b.updatedAt-a.updatedAt ||
        b.handId.localeCompare(a.handId) || b.seat-a.seat).map(copy);
    },
    async save(account,record) {
      const owner=accountKey(account), head=describe(record);
      if (!owner || !head) return {persisted:false,temporary:false};
      // The recorder builds redacted steps. Never persist ad-hoc properties
      // an integration adds to the record (account, wallet, network context).
      const {kind,format,handId,seat,names,firstSeen,updatedAt,revision,status,partial,steps} = record;
      const k=entryKey(head.handId,head.seat), body=copy({kind,format,handId,seat,names,firstSeen,updatedAt,revision,status,partial,steps});
      try {
        await store.put(owner,head,body);
        const existing=temporary.get(owner)?.get(k);
        if (existing && !newer(existing.head,head)) temporary.get(owner).delete(k);
        return {persisted:true,temporary:false};
      } catch {
        const rows=transient(owner);
        if (newer(head,rows.get(k)?.head)) rows.set(k,{head,body});
        return {persisted:false,temporary:true};
      }
    },
    async remove(account,hand,seat) {
      const owner=accountKey(account);
      if (!owner || !accountKey(hand) || !validSeat(seat)) return false;
      hand=hand.toLowerCase();
      temporary.get(owner)?.delete(entryKey(hand,seat));
      try { await store.remove(owner,hand,seat); return true; } catch { return false; }
    },
    async clear(account) {
      const owner=accountKey(account);
      if (!owner) return false;
      temporary.delete(owner);
      try { await store.clear(owner); return true; } catch { return false; }
    }
  };
}

const suits = {S:'♠ 스페이드', H:'♥ 하트', D:'♦ 다이아', C:'♣ 클로버', N:'노기'};
const dateLabel = new Intl.DateTimeFormat('ko-KR', {year:'numeric', month:'short', day:'numeric', hour:'numeric', minute:'2-digit'});
let activeDialog = null;
export function closeLocalReplayLibrary() {
  if (activeDialog?.open) { activeDialog.close(); activeDialog.remove(); activeDialog=null; }
}

export async function openLocalReplayLibrary(library,getAccountId,onReview,accountStore) {
  closeLocalReplayLibrary();
  const owner = accountKey(getAccountId());
  const el = (tag,cls,text) => {
    const node=document.createElement(tag);
    if (cls) node.className=cls;
    if (text != null) node.textContent=text;
    return node;
  };
  const button=(cls,text,fn) => {
    const b=el('button',cls,text); b.type='button'; b.addEventListener('click',fn); return b;
  };
  const d=el('dialog','modal replay-library');
  activeDialog=d;
  d.id='local-replay-library';
  d.setAttribute('aria-labelledby','local-replay-library-heading');
  const close=button('close-icon','×',()=>d.close()); close.setAttribute('aria-label','닫기');
  const main=el('div','modal-inner'), title=el('h2',null,'내 대국 다시 보기');
  title.id='local-replay-library-heading';
  const intro=el('p','replay-library-intro','이 브라우저에서 참가한 정식 대국입니다. 계속 간직하고 싶은 판은 계정에 보관해 다른 기기에서도 볼 수 있어요.');
  const message=el('p','replay-library-status'); message.setAttribute('role','status');
  const toolbar=el('div','replay-library-tools'), list=el('ol','replay-library-entries');
  const actions=el('div','replay-library-bottom'), confirm=el('div','replay-library-confirm');
  confirm.hidden=true; confirm.setAttribute('role','group'); confirm.setAttribute('aria-label','삭제 확인');
  let rows=[], shown=30, busy=false, confirmation=null;
  const savedIds=new Set();
  let savedVersion=0;
  const valid=()=> {
    if (!d.open) return false;
    if (accountKey(getAccountId())===owner && activeDialog===d) return true;
    d.close(); return false;
  };
  const more=button('plain-button','더 보기',()=>{ if(valid()){ shown+=30; draw(); } });
  const clear=button('replay-library-delete','전체 삭제',()=>ask(null,clear));
  function ask(head,trigger) {
    if (!valid() || busy) return;
    confirmation=head;
    const cancel=button('plain-button','취소',()=>{ confirm.hidden=true; trigger.focus(); });
    const yes=button('replay-library-delete','삭제',async()=>{
      if (!valid() || busy) return;
      busy=true; yes.disabled=true; cancel.disabled=true;
      const h=confirmation;
      try {
        const ok=h ? await library.remove(owner,h.handId,h.seat) : await library.clear(owner);
        if (!valid()) return;
        await refresh();
        if (valid()) {
          message.textContent=ok ? (h?'대국 기록을 삭제했어요.':'이 계정의 대국 기록을 모두 삭제했어요.') :
            '현재 탭의 기록을 지웠지만 기기 저장 공간에서 삭제됐는지 확인할 수 없어요.';
          close.focus();
        }
      } finally { busy=false; }
    });
    confirm.replaceChildren(el('strong',null,head?'이 대국 기록을 삭제할까요?':'이 브라우저에 저장된 이 계정의 대국 기록을 모두 삭제할까요?'),cancel,yes);
    // Keep confirmation next to the selected row, including on long mobile lists.
    if (head) trigger.closest('li').append(confirm); else toolbar.after(confirm);
    confirm.hidden=false; cancel.focus();
  }
  function draw() {
    confirm.hidden=true; main.append(confirm);
    const fragment=document.createDocumentFragment();
    for (const h of rows.slice(0,shown)) {
      const row=el('li','replay-library-row'), info=el('div','replay-library-info');
      const top=el('div','replay-library-row-head');
      const date=el('time',null,dateLabel.format(h.updatedAt)); date.dateTime=new Date(h.updatedAt).toISOString();
      top.append(el('strong',h.won?'replay-won':'replay-lost',h.won?'승리':'패배'),date);
      const details=el('div','replay-library-details'), contract=el('span',null,(suits[h.suit] ?? '기루다 미확인') + (h.target != null ? ' '+h.target+'점 공약' : ''));
      if (h.suit==='H' || h.suit==='D') contract.className='replay-red-suit';
      details.append(contract);
      if(h.points!=null) details.append(el('span',null,'여당 득점 '+h.points+'점'));
      if(h.partial) details.append(el('span','replay-library-tag','일부 기록'));
      if(h.temporary) details.append(el('span','replay-library-tag','이 탭에서만'));
      info.append(top,details);
      const open=button('plain-button','복기',async()=>{
        if (!valid() || busy) return;
        busy=true; open.disabled=true;
        try {
          const record=await library.get(owner,h.handId,h.seat);
          if (!valid()) return;
          if (describe(record)?.complete) await onReview(record);
          else { await refresh(); if(valid()) message.textContent='이 대국의 기록을 찾을 수 없어요.'; }
        } finally { busy=false; open.disabled=false; }
      });
      const del=button('replay-library-delete','삭제',()=>ask(h,del));
      for (const [b,verb] of [[open,'복기'],[del,'삭제']]) b.setAttribute('aria-label',date.textContent+' 대국 '+verb);
      const buttons=el('div','vault-actions');
      buttons.append(open);
      if(accountStore){
        const save=button('plain-button','계정에 보관',async()=>{
          if(!valid()||busy)return;
          busy=true;save.disabled=true;
          try {
            await accountStore.bookmark(owner,h.handId);
            if(valid()){savedVersion++;savedIds.add(h.handId);save.textContent='보관됨';message.textContent='계정 보관함에 저장했어요.';}
          } catch(e) {
            if(valid()){message.textContent=e?.message || '계정에 보관하지 못했어요.';save.disabled=false;}
          } finally {busy=false;}
        });
        save.dataset.bookmarkHand=h.handId;
        if(savedIds.has(h.handId)){save.disabled=true;save.textContent='보관됨';}
        buttons.append(save);
      }
      buttons.append(del);row.classList.add('vault-row');row.append(info,buttons); fragment.append(row);
    }
    list.replaceChildren(fragment);
    toolbar.replaceChildren(el('span',null,'저장된 대국 '+rows.length+'판'),clear);
    toolbar.hidden=!rows.length; list.hidden=!rows.length; more.hidden=rows.length<=shown;
    more.textContent='더 보기 ('+Math.min(30,Math.max(0,rows.length-shown))+'판)';
  }
  async function refreshBookmarks(){
    const version=++savedVersion;
    if(!owner || !accountStore?.savedIds) return;
    try {
      const ids=await accountStore.savedIds(owner);
      if(!valid() || savedVersion!==version)return;
      savedIds.clear();for(const id of ids)savedIds.add(id);
      for(const save of list.querySelectorAll('[data-bookmark-hand]')){
        save.disabled=savedIds.has(save.dataset.bookmarkHand);
        save.textContent=save.disabled?'보관됨':'계정에 보관';
      }
    } catch { /* This device's replays are still usable when the account server is offline. */ }
  }
  async function refresh() {
    if (!valid()) return;
    rows=await library.list(owner);
    if (!valid()) return;
    draw();
    message.textContent=library.storageUnavailable?.()?'이 브라우저의 저장 공간을 읽을 수 없어요. 현재 탭에 남은 기록만 표시됩니다.':
      rows.length?'':'아직 저장된 대국이 없어요. 이 브라우저에서 정식 대국을 끝내면 여기에 표시됩니다.';
  }
  actions.append(more);main.append(close,title,intro);
  if(accountStore && owner)main.append(button('device-replays-btn','계정 보관함 열기',()=>{
    if(valid())accountStore.openBookmarks()?.addEventListener('close',()=>{if(valid())refreshBookmarks();},{once:true});
  }));
  main.append(message,toolbar,list,actions,confirm); d.append(main);
  d.addEventListener('close',()=>{ if(activeDialog===d) activeDialog=null; d.remove(); },{once:true});
  document.body.append(d); d.showModal();
  if (!owner) { message.textContent='로그인하면 이 계정의 대국 기록을 볼 수 있어요.'; toolbar.hidden=true; more.hidden=true; return; }
  message.textContent='저장된 대국을 불러오고 있어요.'; toolbar.hidden=true; more.hidden=true;
  void refreshBookmarks();
  await refresh();
}
