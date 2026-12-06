// Local Chrome regression/benchmark. Run "node lab/bench-table-render.mjs".
// For a historical comparison pass --baseline=REV (game-ui.js at that revision).
import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, extname, join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url)), rev=process.argv.find(a=>a.startsWith('--baseline='))?.slice(11);
const baseline=rev && execFileSync('git',['-c','safe.directory='+resolve(root).replaceAll('\\','/'),'show',rev+':game-ui.js'],{cwd:root});
const fixture=`<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/game.css"><main id="board"></main><pre id="result"></pre>
<script type="module">
import {renderGame,clearGame,updateSeatBalances} from '/game-ui.js';
import {createGame,getView} from '/table-deal.js';
try {
  const b=document.querySelector('#board'), base=getView(createGame({random:()=>.51}),0);
  const view={...base,phase:'play',turn:0,trickNo:3,bid:{seat:0,suit:'H',points:15},declarer:0,
    call:{kind:'none'},selfRole:'declarer',friendKnown:true,choices:{...base.choices,bids:[],plays:[],canDeclareSetting:false}};
  function exercise(){
  const opts={pace:'normal',seatBalances:[1000,1000,1000,1000,1000],names:['A','B','C','D','E']};
  const render=()=>renderGame(b,view,opts);
  render();
  function sample(count,rotate) {
    let changed=0;
    const start=performance.now();
    for(let i=0;i<count;i++){
      const nodes=[...b.querySelectorAll('.g-seat')];
      if(rotate) view.turn=(view.turn+1)%5;
      render();
      const after=b.querySelectorAll('.g-seat');
      changed+=nodes.filter((n,j)=>n!==after[j]).length;
      if(after[view.turn].dataset.seat!==String(view.turn)||!after[view.turn].classList.contains('g-seat-active'))throw Error('active seat');
    }
    return {changed,ms:Math.round(performance.now()-start)};
  }
  sample(20,true);
  const same=sample(100,false), changing=sample(100,true);
  updateSeatBalances(b,[500,1000,1000,1000,1000]);
  if(!b.querySelector('[data-chip-seat="0"]').textContent.includes('500칩'))throw Error('live chips');
  render();
  if(!b.querySelector('[data-chip-seat="0"]').textContent.includes('1,000칩'))throw Error('restored chips');
  view.captured=[[],['DA'],[],[],[]]; render();
  if(!b.querySelector('[data-seat="1"] [data-score-card="DA"]'))throw Error('captured point card missing');
  view.friend=1;render();
  if(!b.querySelector('[data-seat="1"] .g-score-covered')||b.querySelector('[data-seat="1"] [data-score-card]'))throw Error('revealed friend pile not covered');
  const oldOptions=new WeakRef(opts),oldHand=new WeakRef(b.querySelector('.g-hand'));
  clearGame(b);
  return {oldOptions,oldHand,same,changing};
  }
  const {oldOptions,oldHand,same,changing}=exercise();
  // End the render stack and give Chrome a separate task for each major collection.
  for(let i=0;i<4;i++){ await new Promise(r=>setTimeout(r,0)); gc(); }
  const released={options:!oldOptions.deref(),hand:!oldHand.deref()};
  let clicks=0;renderGame(b,view,{onRules:()=>{clicks++}}); b.querySelector('[data-do="rules"]').click(); clearGame(b);
  document.querySelector('#result').textContent=JSON.stringify({same,changing,released,clicks});
} catch(e) {document.querySelector('#result').textContent=JSON.stringify({error:String(e.stack||e)})}
</script>`;
const server=createServer(async(req,res)=>{
  try{
    const path=new URL(req.url,'http://localhost').pathname;
    if(path==='/')return res.writeHead(200,{'content-type':'text/html; charset=utf-8'}).end(fixture);
    const f=resolve(root,'.'+path);
    if(!f.startsWith(resolve(root)+sep))return res.writeHead(404).end();
    const data=path==='/game-ui.js' && baseline ? baseline : await readFile(f);
    res.writeHead(200,{'content-type':extname(f)==='.css'?'text/css':'text/javascript'}).end(data);
  }catch{res.writeHead(404).end()}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const profile=await mkdtemp(join(tmpdir(),'mighty-render-'));
try{
  const binary=process.env.CHROME_PATH ?? (process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':'chromium');
  const child=spawn(binary,['--headless=new','--dump-dom','--disable-gpu','--disable-background-networking','--no-first-run','--disable-extensions',
    '--js-flags=--expose-gc','--virtual-time-budget=30000','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--user-data-dir='+profile,'http://127.0.0.1:'+server.address().port+'/'],{windowsHide:true,stdio:['ignore','pipe','ignore']});
  let dom='';child.stdout.on('data',s=>{dom+=s});
  const timeout=setTimeout(()=>child.kill(),60000);
  try{await new Promise((res,rej)=>{child.once('error',rej);child.once('exit',n=>n===0?res():rej(Error('Chrome exit '+n)))})}finally{clearTimeout(timeout)}
  const data=JSON.parse(dom.match(/<pre id="result">([^<]+)<\/pre>/)?.[1]||'null');
  assert.ok(data && !data.error,JSON.stringify(data));console.log(JSON.stringify(data));
  assert.equal(data.clicks,1);
  if(!baseline){
    assert.equal(data.same.changed,0);assert.equal(data.changing.changed,200);
    assert.deepEqual(data.released,{options:true,hand:true});
  }
}finally{
  server.closeAllConnections();server.close();
  if(dirname(profile)===resolve(tmpdir()))await rm(profile,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
}
