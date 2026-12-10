const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const ensureId = id => {
  if (typeof id !== 'string' || !uuid.test(id)) throw new Error('대국 기록을 확인할 수 없어요.');
  return id;
};
const ownerChanged = () => new Error('계정이 변경됐어요. 목록을 다시 열어 주세요.');
const publicOps = new Set(['hall','hall-weekly','public-replay']);

export function createReplayVault(client, {fetcher=globalThis.fetch}={}) {
  async function request(payload, owner) {
    if (!client.url || !client.publishableKey) throw new Error('계정 기록 서버에 연결할 수 없어요.');
    const isPublic=publicOps.has(payload.op);
    const checkOwner=()=>{if (!isPublic && (!owner || client.state.user?.id !== owner)) throw ownerChanged();};
    checkOwner();
    const headers={'Content-Type':'application/json',apikey:client.publishableKey};
    if (!isPublic) {
      const token=await client.accessToken(); checkOwner();
      if (!token) throw new Error('로그인 후 다시 시도해 주세요.');
      headers.Authorization='Bearer '+token;
    }
    const res=await fetcher(client.url.replace(/\/$/,'')+'/functions/v1/replay-vault',{
      method:'POST',headers,body:JSON.stringify(payload),cache:'no-store',redirect:'error',signal:AbortSignal.timeout(20000)
    });
    checkOwner();
    const data=await res.json().catch(()=>null);
    checkOwner();
    if (!res.ok || !data || data.error) {
      const reason=String(data?.code || '');
      if (res.status === 401) throw new Error('로그인이 만료됐어요. 다시 로그인해 주세요.');
      if (res.status === 403) throw new Error('이 계정으로는 해당 기록을 열 수 없어요.');
      if (res.status === 404 && !['mine','hall','hall-weekly'].includes(payload.op)) throw new Error('이 대국의 복기 기록을 찾을 수 없어요.');
      if (res.status===409 || reason==='bookmark_limit') throw new Error('계정 보관함이 가득 찼어요. 기존 기록을 보관 해제한 뒤 다시 시도해 주세요.');
      throw new Error('기록 서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.');
    }
    return data;
  }
  function confirmReplay(data,kind,handId) {
    const r=data.record;
    if (r?.kind!==kind || r.format!==1 || r.status!=='complete' || !Array.isArray(r.steps) ||
      r.steps.at(-1)?.event?.type !== 'result' || (handId && r.handId!==handId)) {
      throw new Error('이 대국의 복기 기록을 열 수 없어요.');
    }
    return r;
  }
  return {
    hall:async(period='all')=>{
      const data=await request({op:period==='weekly'?'hall-weekly':'hall'});
      if(!Array.isArray(data.rows)) throw new Error('순위를 불러올 수 없어요.');
      return {rows:data.rows.slice(0,10)};
    },
    mine:async owner=>{
      const data=await request({op:'mine'},owner);
      if(!Array.isArray(data.top)||!Array.isArray(data.bookmarks)) throw new Error('계정 기록을 불러올 수 없어요.');
      return data;
    },
    bookmark:async(owner,handId)=>request({op:'save',handId:ensureId(handId)},owner),
    remove:async(owner,handId)=>request({op:'remove',handId:ensureId(handId)},owner),
    replay:async(owner,handId)=>confirmReplay(await request({op:'replay',handId:ensureId(handId)},owner),'official-personal',handId),
    publicReplay:async entryId=>confirmReplay(await request({op:'public-replay',entryId:ensureId(entryId)}),'official-public'),
  };
}
