const uuid=/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const headers={'content-type':'application/json; charset=utf-8','cache-control':'no-store',
  'access-control-allow-origin':'*','access-control-allow-methods':'POST, OPTIONS',
  'access-control-allow-headers':'authorization, apikey, content-type, x-client-info'};
const errors={
  notice_changed:[409,'새로고침한 뒤 변경된 탈퇴 안내를 확인해 주세요.'],
  invalid:[400,'탈퇴 확인과 현재 비밀번호를 입력해 주세요.'],
  login_required:[401,'로그인 상태를 확인한 뒤 다시 시도해 주세요.'],
  invalid_password:[403,'현재 비밀번호가 맞지 않습니다.'],
  mfa_required:[403,'추가 인증을 완료한 후 다시 시도해 주세요.'],
  account_changed:[409,'로그인 계정이 변경되었습니다. 계정 정보를 확인해 주세요.'],
  rate_limited:[429,'요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.'],
  unavailable:[503,'지금은 탈퇴 결과를 확인할 수 없습니다. 잠시 후 로그인 상태를 확인해 주세요.']
};
const json=(payload,status=200)=>new Response(JSON.stringify(payload),{status,headers});
const fail=key=>json({code:key,error:errors[key][1]},errors[key][0]);
const success=()=>json({ok:true});
const emailOf=u=>typeof u?.email==='string'?u.email.trim().toLowerCase():'';
const confirmed=u=>uuid.test(u?.id??'')&&emailOf(u)&&u.email_confirmed_at&&!u.deleted_at;
const body=async res=>res.json().catch(()=>null);
const notFound=async res=>res.status===404&&(await body(res))?.error_code==='user_not_found';
// Auth's /user endpoint validates the bearer before we consult its assurance level.
function meetsAssurance(user,bearer) {
  if (!user.factors?.some(f=>f.status==='verified')) return true;
  try {
    const raw=bearer.split('.')[1].replaceAll('-','+').replaceAll('_','/');
    return JSON.parse(atob(raw)).aal==='aal2';
  }catch{return false;}
}

async function readConfirmation(request) {
  if(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json'||
     Number(request.headers.get('content-length'))>8192)return;
  const reader=request.body?.getReader();
  if(!reader)return;
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let size=0,text='';
  try{
    for(;;){
      const {done,value}=await reader.read(); if(done)break;
      if((size+=value.byteLength)>8192){await reader.cancel();return;}
      text+=decoder.decode(value,{stream:true});
    }
  }finally{reader.releaseLock();}
  const v=JSON.parse(text+decoder.decode());
  if(v&&Object.keys(v).every(k=>k==='password'||k==='confirm')&&
      typeof v.password==='string'&&v.password.length>0&&v.password.length<=4096){
    if(v.confirm===true)return null; // An older screen did not disclose retained Hall names.
    if(v.confirm==='hall-name-v1')return v.password;
  }
}

export function withdrawalHandler({url,publicKey,serviceKey,send=fetch}) {
  const adminHeaders={apikey:serviceKey,...(serviceKey&&!serviceKey.startsWith('sb_secret_')?{authorization:'Bearer '+serviceKey}:{})};
  const call=(path,init)=>send(url+path,{...init,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(12000)});
  return async request=>{
    if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
    if(request.method!=='POST')return json({code:'method',error:'POST 요청을 사용해 주세요.'},405);
    if(!url||!publicKey||!serviceKey)return fail('unavailable');
    const bearer=request.headers.get('authorization');
    if(!/^Bearer [^\s]+$/i.test(bearer??''))return fail('login_required');
    let password;
    try{password=await readConfirmation(request);}catch{}
    if(password===undefined)return fail('invalid');
    if(password===null)return fail('notice_changed');
    let proofToken=null,deleted=false;
    try{
      const current=await call('/auth/v1/user',{headers:{apikey:publicKey,authorization:bearer}});
      if(current.status===429)return fail('rate_limited');
      if(!current.ok)return fail([401,403,404].includes(current.status)?'login_required':'unavailable');
      const user=await body(current);
      if(!confirmed(user))return fail('login_required');
      if(!meetsAssurance(user,bearer))return fail('mfa_required');

      // Fail closed if the history-preserving DB migration isn't installed yet.
      const ready=await call('/rest/v1/rpc/mighty_withdrawal_ready',{method:'POST',
        headers:{...adminHeaders,'content-type':'application/json'},body:'{}'});
      if(!ready.ok||await body(ready)!==true)return fail('unavailable');

      const auth=await call('/auth/v1/token?grant_type=password',{method:'POST',
        headers:{apikey:publicKey,'content-type':'application/json'},
        body:JSON.stringify({email:user.email,password})});
      if(auth.status===429)return fail('rate_limited');
      const proof=await body(auth);
      if(!auth.ok)return fail(['invalid_credentials','invalid_grant'].includes(proof?.error_code??proof?.error)?
        'invalid_password':'unavailable');
      if(typeof proof?.access_token!=='string'||!proof.access_token)return fail('unavailable');
      proofToken=proof.access_token;
      if(!confirmed(proof.user)||proof.user.id.toLowerCase()!==user.id.toLowerCase()||
          emailOf(proof.user)!==emailOf(user))return fail('account_changed');

      const path='/auth/v1/admin/users/'+user.id;
      // Auth removes the verified UUID and its sessions. DB triggers preserve
      // the remaining players' history and accounting in the same transaction.
      try{
        const removed=await call(path,{method:'DELETE',headers:{...adminHeaders,'content-type':'application/json'},
          body:JSON.stringify({should_soft_delete:false})});
        if(removed.ok||await notFound(removed)){deleted=true;return success();}
        if(removed.status===429)return fail('rate_limited');
        if(removed.status<500)return fail('unavailable');
      }catch{/* Auth may have committed before the connection was lost. */}
      const checked=await call(path,{headers:adminHeaders});
      if(await notFound(checked)){deleted=true;return success();}
      return fail('unavailable');
    }catch{return fail('unavailable');}
    finally{
      if(proofToken&&!deleted){
        // Clean up just the transient password proof if the operation failed.
        try{await call('/auth/v1/logout?scope=local',{method:'POST',headers:{apikey:publicKey,authorization:'Bearer '+proofToken}});}catch{}
      }
    }
  };
}
