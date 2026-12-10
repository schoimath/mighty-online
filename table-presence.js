export const TABLE_IDLE_MS = 180_000;

// A room revision, an AI move, a heartbeat and a focus event are not user input.
export function tablePresence(onExpire, {now=Date.now, later=setTimeout, cancel=clearTimeout}={}) {
  let visit=null, last=0, timer, expired=false;
  function check() {
    if(visit==null || expired)return;
    cancel(timer);
    const remaining=last+TABLE_IDLE_MS-now();
    if(remaining<=0){expired=true;onExpire(visit);return;}
    timer=later(check,remaining);
  }
  return {
    sync(key){
      if(visit===key)return;
      cancel(timer);visit=key;expired=false;last=now();check();
    },
    input(){
      if(visit==null || expired)return;
      if(now()-last>=TABLE_IDLE_MS){check();return;}
      last=now(); // existing timer rechecks against this timestamp
    },
    check, marker:()=>visit==null ? null : last
  };
}

export function settledWithoutChips(data) {
  const seat=data?.mySettlementSeat??data?.seat;
  return Boolean(data?.game?.result && Number.isInteger(seat) && seat>=0 && seat<5 &&
    Number.isSafeInteger(data.seatBalances?.[seat]) && data.seatBalances[seat]<=0);
}

export function bustNotice(data) {
  const points=data?.myDelta,chips=data?.myChipDelta??points, signed=n=>(n>0?'+':'')+n.toLocaleString('ko-KR');
  const result=Number.isSafeInteger(points) && Number.isSafeInteger(chips) ?
    '이번 판 '+signed(points)+'점, 칩 증감 '+signed(chips)+'칩입니다. ' : '';
  return result+'정산 후 칩 잔액이 0 이하가 되어 로비로 돌아왔습니다. 한국시간 다음 날 100칩으로 복구됩니다.';
}
