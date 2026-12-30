'use strict'
const $=s=>document.querySelector(s),dock=$('#dock'),fs={}
const esc=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const ic=()=>'',hex=(n,len=2)=>n.toString(16).toUpperCase().padStart(len,'0')
const authName='micro.study.personal.v3'
let access=''
try{access=localStorage.getItem(authName)||''}catch{}
if(initialKey){access=initialKey;try{localStorage.setItem(authName,access)}catch{}}
const schema=access?'micro.study.cloud.v2':'micro.study.local.v2',questions=new Map(bank.map(q=>[q.id,q]))
const chapters=['','概论与信息表示','ARM 微处理器','ARM 指令系统','汇编程序设计','存储器','总线技术','中断与异常','I/O 接口']
const uuid=()=>crypto.randomUUID(),statusBtn=$('#sync')
let saved={},persistent=true
try{saved=JSON.parse(localStorage.getItem(schema)||'{}')}catch{persistent=false}
const device=saved.device||uuid(),state={studioV1:saved.st||{log:{},fav:{},draft:{},round:null}},store=state.studioV1
let pending=saved.pending||[],cursor=saved.cursor||0,historyRows=saved.history||[],remote=[],revision=saved.revision||0,acked=saved.acked||0
let timer,running=false,again=false,stale=false,first=true
const committed=saved.committed||{}
const modal=(title,body)=>{$('#content').innerHTML='<h2>'+esc(title)+'</h2>'+body;dock.showModal()}
function status(word,bad=false){statusBtn.textContent=word;statusBtn.dataset.alert=bad}
function note(s){$('#message').textContent=s}
function remember(){
 if(stale)return
 try{
  localStorage.setItem(schema,JSON.stringify({device,st:store,committed,pending,history:historyRows.slice(access?-120:-1800),cursor,revision,acked}))
  persistent=true
 }catch{persistent=false;note('浏览器空间不足。请保持联网，等待同步成功后再退出。')}
}
function takeSnapshot(){
 let a=store.round
 if(!a)return null
 let key=a.ids[a.i]
 return {round:{...a,results:a.results.map((r,i)=>i===a.i?r:{solo:r.solo})},draft:store.draft[key]||null}
}
let lastShot=JSON.stringify(takeSnapshot())
function enqueue(kind,data){
 const event={kind,id:uuid(),at:new Date().toISOString(),...data}
 if(access)pending.push(event)
 else if(kind==='attempt'){
   event.seq=++cursor;historyRows.push(event)
 }
}
function save(){
 if(!access){remember();status('本机 · 配对');return}
 let shot=JSON.stringify(takeSnapshot())
 if(shot!==lastShot){revision++;lastShot=shot}
 remember()
 if(pending.length||revision!==acked){
  status('待同步',true);clearTimeout(timer)
  timer=setTimeout(sync,pending.length?35:650)
 }
}
function replay(e){
 const k=e.qid
 if(e.kind==='favorite'){store.fav[k]=e.value;return}
 const prev=committed[k],last=Date.parse(e.at),level=e.solo?Math.min(4,(prev?.level||0)+1):0
 const due=level?(Math.floor((last+28800000)/86400000)+[0,1,2,4,7][level])*86400000-28800000:last+600000
 store.log[k]=committed[k]={n:(prev?.n||0)+1,last,level,due,redo:!e.solo,answer:e.answer,ticks:e.ticks}
 historyRows.push(e)
}
function setRemote(){
 const box=$('#other');if(!box)return
 box.innerHTML=remote.map((x,i)=>`<button class="continue" onclick="pickRemote(${i})">接着另一台设备练 · ${esc(x.round.ids[x.round.i])}　${x.round.i+1} / ${x.round.ids.length}　${esc(stamp(x.time))}</button>`).join('')
}
function pickRemote(i){
 const a=remote[i]
 if(!a||store.round&&!confirm('切换到另一台设备的进度？本机未提交的草稿仍会按题号保留。'))return
 let k=a.round.ids[a.round.i]
 if(store.draft[k]?.v?.some(Boolean)&&!confirm('本题已有本机草稿，使用另一台设备上的内容替代它？'))return
 store.round=structuredClone(a.round)
 if(a.draft)store.draft[k]=structuredClone(a.draft);else delete store.draft[k]
 Studio.resume()
}
async function sync(){
 if(!access){status('本机 · 配对');return}
 if(stale)return
 if(running){again=true;return}
 running=true;clearTimeout(timer);status('同步中')
 const batch=pending.slice(0,16),rev=revision,shot=rev!==acked?JSON.parse(lastShot):undefined
 try{
  const data=await rpc('sync',{device,revision:rev,shot,events:batch,since:cursor},access)
  if(data.denied){status('重新配对',true);note('配对码已失效，请点右上角重新连接。未提交的记录仍留在本机。');return}
  let {events,others,more,accepted}=data
  if(stale)return
  if(accepted!=null&&accepted>rev){stale=true;note('同一浏览器有更新的进度，请刷新后继续。');status('请刷新',true);return}
  if(shot!==undefined)acked=rev
  pending.splice(0,batch.length)
  for(let e of events){
   if(e.seq<=cursor)continue
   if(!questions.has(e.qid)){cursor=e.seq;continue}
   if(cursor===0){historyRows=[]}
   replay(e);cursor=e.seq
  }

  remote=others.filter(o=>o.round?.ids?.every(k=>questions.has(k))&&o.round.ids[o.round.i])
  remember()
  if(more||pending.length||acked!==revision){again=true;status('同步中')}
  else status('已同步')
  if(persistent)note('')
  if((first||events.length)&&fs.view==='studio'&&$('#bList')&&!$('#bSearch')?.matches(':focus')&&!$('#bList details[open]'))Studio.home()
  if(events.length&&fs.view==='history')historyPage()
  if(fs.view==='round'&&$('#bFav')){
   let yes=!!store.fav[store.round.ids[store.round.i]]
   $('#bFav').textContent=yes?'★ 已收藏':'☆ 收藏';$('#bFav').setAttribute('aria-pressed',String(yes))
  }
  first=false;setRemote()
 }catch(err){
  status(persistent?'已存本机':'重试同步',true)
  note((persistent?'暂未同步，已保存在本机。':'同步和本机保存均未成功，请勿退出。')+'网站可访问后会自动重试。')
 }finally{running=false;if(again){again=false;setTimeout(sync,80)}}
}
function refreshSession(){location.reload()}
function manualSync(){dock.close();if(stale)refreshSession();else sync()}
window.addEventListener('storage',e=>{if(e.key===authName){location.reload();return}if(e.key===schema&&e.newValue){
 const incoming=JSON.parse(e.newValue)
 if(incoming.revision===revision&&incoming.cursor===cursor&&!incoming.pending?.length)return
 if(!pending.length&&revision===acked&&document.hidden){stale=true;return}
 stale=true;status('请刷新',true);note('另一标签页已保存新进度。请保留本页草稿，刷新后继续。')
}})
window.addEventListener('online',sync)
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&stale&&!pending.length&&revision===acked)refreshSession();else if(!document.hidden||pending.length||revision!==acked)sync()})
setInterval(()=>{if(!document.hidden)sync()},30000)
function mount(body,view){
 $('#focus').innerHTML=body
 for(let b of document.querySelectorAll('.tabs button'))b.classList.toggle('active',b.id===(view==='history'?'history':store.filter.scope==='wrong'?'errors':'practice'))
 window.scrollTo(0,0);setRemote()
}
function welcome(done,wrong,due){
 return `<div class="hero"><div class="intro"><div class="eyebrow"><i></i>微机原理与接口技术</div><h1>今天练哪一章？</h1>
 <div class="heroStats"><button onclick="Studio.filter('all',0,'fresh')">已练 <b>${done}</b> / 360</button><button onclick="Studio.filter('all',0,'wrong')">待重练 <b>${wrong}</b></button><button onclick="Studio.filter('all',0,'due')">到期 <b>${due}</b></button></div>
 <div class="meter"><span style="width:${100*done/360}%"></span></div></div>${desk}</div>`
}
const stamp=at=>new Date(at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
function retryId(id){Studio.filter();Studio.start(id)}
function historyPage(){
 fs.view='history'
 let stats=Object.entries(store.log),done=stats.length,total=stats.reduce((t,[,r])=>t+r.n,0)
 let rows=chapters.slice(1).map((c,i)=>{
 const a=stats.filter(([k])=>questions.get(k)?.ch===i+1),good=a.filter(([,r])=>!r.redo).length
 return `<div class="chapter"><button class="plain" onclick="Studio.filter('all',${i+1})">${c}</button><div class="meter"><span style="width:${100*good/(a.length||1)}%"></span></div><span>${good} / ${a.length}</span></div>`
 }).join('')
 let recent=historyRows.slice(-40).reverse().map(e=>{
 let q=questions.get(e.qid)
 let ans=q.options?(q.options[e.choice]||'未选择'):e.answer.join('　')
 return `<details class="log"><summary>${e.qid}　${e.solo?'独立通过':e.skip?'看过解析':e.ok?'有提示':'待重练'}　<small>${stamp(e.at)}</small></summary><p class="ans">${esc(q.stem.replace(/<\/?(?:code|sub|sup|strong)>/g,''))}</p><b>当时的作答</b><pre>${esc(ans||'未作答')}</pre><button onclick="retryId('${e.qid}')">重新做一遍</button></details>`
 }).join('')
 mount(`<div class="studio"><div class="eyebrow"><i></i>学习记录</div><h1>已经练过 ${done} 道题</h1><p>累计提交 ${total} 次。下表按各题最近一次表现统计，显示独立通过数 / 已练题数。</p><section class="work">${rows}</section><div class="row"><button class="go" onclick="Studio.filter('all',0,'wrong')">重练错题</button><button onclick="Studio.filter('all',0,'fav')">我的收藏</button><button onclick="Studio.filter('all',0,'due')">到期复习</button></div><section class="work"><h2>最近作答</h2>${recent||'<p>还没有作答记录。先选三道题试试。</p>'}</section><details><summary>复习数据与 GPT</summary><p>这里显示最近 40 次记录。简答按要点自评，代码通过样例不代表所有输入都正确。</p><p>${access?'作答写入个人私有 GitHub，复习摘要约每两小时更新。请 GPT 读取 ClayAllan/micro-study 的 COACH.md 和 progress/summary.md，分析薄弱点，再给一道不带答案的变式。':'未配对时，进度只保存在当前浏览器中，可导出最近 1800 条作答交给 GPT 分析。'}</p><button onclick="downloadLog()">导出已提交记录</button></details></div>`,'history')
}
async function downloadLog(){
 try{
 let after=0,all=[]
 if(!access)all=historyRows.slice(-1800)
 while(access){
 let batch=await rpc('export',{after},access)
 if(!Array.isArray(batch))throw Error()
 all.push(...batch)
 if(batch.length<60)break
 after=batch.at(-1).seq
 }
 let a=document.createElement('a')
 a.href=URL.createObjectURL(new Blob([all.map(x=>JSON.stringify(x)+'\n').join('')],{type:'application/x-ndjson'}))
 a.download='attempts.jsonl';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),6000)
 }catch{note('导出失败，请联网后重试。')}
}
