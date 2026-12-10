import {replayProjection} from './projection.js';
const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s);
const errors={login_required:[401,'로그인이 필요합니다.'],unavailable:[404,'이 대국의 복기 기록을 열 수 없습니다.'],
  invalid:[400,'요청 내용을 확인해 주세요.'],bookmark_limit:[409,'계정에 보관할 수 있는 대국 수를 모두 사용했습니다.'],
  server:[503,'기보 서버에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.']};
const headers={'content-type':'application/json; charset=utf-8','cache-control':'no-store',
  'access-control-allow-origin':'*','access-control-allow-methods':'POST, OPTIONS',
  'access-control-allow-headers':'authorization,apikey,content-type,x-client-info'};
const json=(v,s=200)=>new Response(JSON.stringify(v),{status:s,headers});
const fail=c=>json({error:errors[c][1],code:c},errors[c][0]);
export function vaultHandler({url,publicKey,serviceKey,send=fetch}) {
  return async req=>{
    if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
    if(req.method!=='POST')return json({error:'POST 요청을 사용해 주세요.'},405);
    if(!url||!publicKey||!serviceKey)return fail('server');
    let payload;
    try {
      if(Number(req.headers.get('content-length'))>1024)return fail('invalid');
      const text=await req.text();if(text.length>1024)return fail('invalid');
      payload=JSON.parse(text);
    }catch{return fail('invalid');}
    const {op,handId,entryId,offset=0}=payload??{};
    const hall=op==='hall'||op==='hall-weekly';
    if(!['hall','hall-weekly','mine','save','remove','replay','public-replay'].includes(op)||
      (['save','remove','replay'].includes(op)&&!uuid(handId))||(op==='public-replay'&&!uuid(entryId))||
      !Number.isInteger(offset)||offset<0||offset>2147483647)return fail('invalid');
    try {
      let id=null;
      if(!hall&&op!=='public-replay') {
        const bearer=req.headers.get('authorization');
        if(!/^Bearer [^\s]+$/i.test(bearer??''))return fail('login_required');
        const res=await send(url+'/rest/v1/rpc/mighty_game_session',{method:'POST',body:'{}',headers:{'Content-Type':'application/json',apikey:publicKey,authorization:bearer}});
        if(!res.ok)return fail(res.status>=500?'server':'login_required');
        const user=await res.json();
        if(!uuid(user.id)||!user.email||!user.email_confirmed_at)return fail('login_required');
        id=user.id;
      }
      const res=await send(url+'/rest/v1/rpc/mighty_replay_vault',{method:'POST',
        headers:{apikey:serviceKey,'content-type':'application/json',...(serviceKey.startsWith('sb_secret_')?{}:{authorization:'Bearer '+serviceKey})},
        body:JSON.stringify({p_op:op,p_user:id,p_hand:['save','remove','replay'].includes(op)?handId:null,
          p_entry:op==='public-replay'?entryId:null,p_offset:hall?offset:0})});
      if(!res.ok)return fail('server');
      const result=await res.json();
      if(result?.failure)return fail(Object.hasOwn(errors,result.failure)?result.failure:'server');
      if(op==='public-replay'||op==='replay'){
        try {return json({record:replayProjection(result,{publicOnly:op==='public-replay',entryId})});}
        catch{return fail('unavailable');}
      }
      if(hall&&Array.isArray(result?.rows))return json({rows:result.rows,more:result.more===true});
      if(op==='mine'&&Array.isArray(result?.top)&&Array.isArray(result?.bookmarks))return json({top:result.top,bookmarks:result.bookmarks,bookmarkLimit:result.bookmarkLimit});
      if((op==='save'||op==='remove')&&result?.ok===true)return json({ok:true});
      return fail('server');
    }catch{return fail('server');}
  };
}
