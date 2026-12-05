// Starts a fresh loopback-only cluster. There is deliberately no way to give
// this harness an existing database URL; the fixtures may only touch temp data.
import {randomUUID} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:net';
const run=promisify(execFile);
export async function localNativeDB(binaries,pgModule){
  const pg=(await import(pathToFileURL(resolve(pgModule)).href)).default;
  const root=await mkdtemp(join(tmpdir(),'mighty-economy-test-')),data=join(root,'data');
  const suffix=process.platform==='win32'?'.exe':'', exe=name=>join(resolve(binaries),name+suffix);
  const socket=createServer();await new Promise((ok,no)=>socket.once('error',no).listen(0,'127.0.0.1',ok));
  const port=socket.address().port;await new Promise(ok=>socket.close(ok));
  const pass=randomUUID(),pw=join(root,'pw');
  await writeFile(pw,pass+'\n',{mode:0o600});
  let started=false,primary;
  const connect=async()=>{const c=new pg.Client({host:'127.0.0.1',port,database:'postgres',user:'postgres',password:pass});await c.connect();return c;};
  const close=async()=>{
    try{if(primary)await primary.end();}finally{
      if(started)await run(exe('pg_ctl'),['-D',data,'-m','immediate','-w','stop'],{windowsHide:true,timeout:30000});
      if(dirname(resolve(root))!==resolve(tmpdir())||!/^mighty-economy-test-[a-z0-9]+$/i.test(basename(root)))throw Error('Unexpected temporary database path');
      await rm(root,{recursive:true,force:true,maxRetries:3});
    }
  };
  try{
    await run(exe('initdb'),['-D',data,'-U','postgres','--auth=scram-sha-256','--pwfile='+pw,'-E','UTF8','--no-locale'],{windowsHide:true,timeout:120000});
    await rm(pw);
    await run(exe('pg_ctl'),['-D',data,'-l',join(root,'server.log'),'-o','-h 127.0.0.1 -p '+port,'-w','start'],{windowsHide:true,timeout:60000});started=true;
    primary=await connect();
    return {query:(...args)=>primary.query(...args),exec:s=>primary.query(s),connect,close,
      transaction:async f=>{await primary.query('begin');try{const r=await f({query:(...a)=>primary.query(...a),exec:s=>primary.query(s)});await primary.query('commit');return r;}
        catch(e){await primary.query('rollback');throw e;}}};
  }catch(e){await close();throw e;}
}
