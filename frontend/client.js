'use strict'
const $=s=>document.querySelector(s),dock=$('#dock'),fs={}
const esc=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const ic=()=>'',hex=(n,len=2)=>n.toString(16).toUpperCase().padStart(len,'0')
const schema=peer?'micro.study.friend.v1.'+peer.namespace:access?'micro.study.cloud.v2':'micro.study.local.v2',questions=new Map(bank.map(q=>[q.id,q]))
const chapters=['','概论与信息表示','ARM 微处理器','ARM 指令系统','汇编程序设计','存储器','总线技术','中断与异常','I/O 接口']
const uuid=()=>crypto.randomUUID(),statusBtn=$('#sync')
let saved={},persistent=true,lastStored=null
try{
 lastStored=localStorage.getItem(schema)
 saved=JSON.parse(lastStored||'{}')||{}
}catch{persistent=false}
const device=saved.device||uuid(),state={studioV1:saved.st||{log:{},fav:{},draft:{},round:null}},store=state.studioV1
let pending=saved.pending||[],cursor=saved.cursor||0,historyRows=saved.history||[],remote=[],revision=saved.revision||0,acked=saved.acked||0
let timer,running=false,again=false,stale=false
const committed=saved.committed||{}
const modal=(title,body)=>{$('#content').innerHTML='<h2 id="dialogTitle">'+esc(title)+'</h2>'+body;dock.showModal();dock.scrollTop=0}
function status(word,bad=false){statusBtn.textContent=word;statusBtn.dataset.alert=bad}
function note(s){$('#message').textContent=s}
function remember(){
 if(stale)return
 try{
  const cached=localStorage.getItem(schema)
  // A storage event may not have run yet when another tab has just saved.
  if(cached!==lastStored){pauseStale();return}
  const encoded=JSON.stringify({device,st:store,committed,pending,history:historyRows.slice(access?-120:-1800),cursor,revision,acked})
  if(encoded!==lastStored)localStorage.setItem(schema,encoded)
  lastStored=encoded
  if(!persistent)note('')
  persistent=true
 }catch{
  persistent=false
  note(access?'本机保存失败。请保持联网，等同步完成再退出。':'浏览器无法保存记录。退出前请到学情页导出备份，或换用允许存储的浏览器。')
 }
}
function takeSnapshot(){
 let a=store.round
 if(!a)return null
 let key=a.ids[a.i]
 // Swiping allows gaps before completed answers. Keep them explicit across JSON round trips.
 const shot={round:{...a,results:Array.from(a.results,r=>r??null)},draft:store.draft[key]||null}
 if(new TextEncoder().encode(JSON.stringify(shot)).length>58000){
  // Keep the current work intact. Previous long answers are still in the attempt log.
  shot.round.results=shot.round.results.map((r,i)=>i===a.i||!r?.v?.length?r:{...r,v:[],ran:false,omitted:true})
 }
 return shot
}
let lastShot=JSON.stringify(takeSnapshot())
function enqueue(kind,data){
 const event={kind,id:uuid(),at:new Date().toISOString(),...data}
 if(access)pending.push(event)
 else if(kind==='attempt'){
   event.seq=++cursor;historyRows.push(event)
 }
 if(kind==='attempt')store.log[event.qid]=attemptStats(store.log[event.qid],event)
}
let waitingSince=0,retryAt=0
function schedulePeers(){
 if(!waitingSince)waitingSince=Date.now()
 clearTimeout(timer)
 timer=setTimeout(sync,Math.max(retryAt-Date.now(),Math.min(2300,7000-(Date.now()-waitingSince))))
}
function save(){
 if(stale)return
 if(peer){
  remember()
  if(stale)return
  if(pending.length){status('待同步',true);schedulePeers()}
  return
 }
 if(!access){remember();if(!stale)status(persistent?'本机 · 配对':'未保存',!persistent);return}
 let shot=JSON.stringify(takeSnapshot())
 if(shot!==lastShot){revision++;lastShot=shot}
 remember()
 if(stale)return
 if(pending.length||revision!==acked){
  status('待同步',true);clearTimeout(timer)
  timer=setTimeout(sync,pending.length?35:650)
 }
}
// Use answer time, not upload time. Four chronological results determine the review interval.
function attemptStats(prev,e){
 const time=Date.parse(e.at)
 const tail=prev?.tail??(prev?Array.from({length:prev.level||1},()=>[prev.last,!prev.redo]):[])
 const recent=[...tail,[time,e.solo]].sort((a,b)=>a[0]-b[0]).slice(-4)
 const last=recent.at(-1)[0]
 let level=0
 for(let i=recent.length-1;i>=0&&recent[i][1];i--)level++
 const due=level?(Math.floor((last+28800000)/86400000)+[0,1,2,4,7][level])*86400000-28800000:last+600000
 const latest=time===last?e:prev
 return {n:(prev?.n||0)+1,last,level,due,redo:!level,answer:latest.answer,ticks:latest.ticks,tail:recent}
}
function replay(e){
 const k=e.qid
 if(e.kind==='favorite'){store.fav[k]=e.value;return}
 store.log[k]=committed[k]=attemptStats(committed[k],e)
 historyRows.push(e)
}
function withPending(rows){
 const byId=new Map(rows.map(e=>[e.id,e]))
 for(const e of pending)if(e.kind==='attempt'&&!byId.has(e.id))byId.set(e.id,e)
 return [...byId.values()].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))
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
 if(!access){status(persistent?'本机 · 配对':'未保存',!persistent);return}
 if(stale)return
 if(Date.now()<retryAt){clearTimeout(timer);timer=setTimeout(sync,retryAt-Date.now()+100);return}
 if(running){again=true;return}
 waitingSince=0
 running=true;clearTimeout(timer);status('同步中')
 const batch=pending.slice(0,peer?6:16),rev=revision,shot=rev!==acked?JSON.parse(lastShot):undefined
 try{
  const data=peer?await peer.sync(cursor,batch):await rpc('sync',{device,revision:rev,shot,events:batch,since:cursor},access)
  if(data.denied){status('重新配对',true);note('配对码已失效，请点右上角重新连接。未提交的记录仍留在本机。');return}
  let {events,others,more,accepted}=data
  if(stale)return
  if(accepted!=null&&accepted>rev){pauseStale();return}
  if(!Array.isArray(events)||!Array.isArray(others))throw Error('invalid')
  if(shot!==undefined)acked=rev
  // A page may stop before our just-written rows. Keep them visible until replay catches up.
  const received=new Set(events.map(e=>e.id))
  if(!more)pending.splice(0,batch.length)
  pending=pending.filter(e=>!received.has(e.id))
  const updated=new Set()
  for(let e of events){
   if(e.seq<=cursor)continue
   if(!questions.has(e.qid)){cursor=e.seq;continue}
   if(cursor===0){historyRows=[]}
   replay(e);cursor=e.seq
   if(e.kind==='attempt')updated.add(e.qid)
  }

  for(const e of pending){
   if(e.kind==='favorite')store.fav[e.qid]=e.value
   else if(updated.has(e.qid))store.log[e.qid]=attemptStats(store.log[e.qid],e)
  }
  remote=others.filter(o=>o.round?.ids?.every(k=>questions.has(k))&&o.round.ids[o.round.i])
  remember()
  if(stale)return
  if(more||pending.length||acked!==revision){again=true;status('同步中')}
  else status('已同步')
  if(persistent)note('')
  if(events.length&&fs.view==='studio'&&$('#bList')&&!$('#bSearch')?.matches(':focus'))refreshView(Studio.home)
  if(events.length&&fs.view==='history')refreshView(historyPage)
  if(fs.view==='round'&&$('#bFav')){
   let yes=!!store.fav[store.round.ids[store.round.i]]
   $('#bFav').textContent=yes?'★ 已收藏':'☆ 收藏';$('#bFav').setAttribute('aria-pressed',String(yes))
  }
  setRemote()
 }catch(err){
  if(peer&&err.retry){
   status('等待同步',true)
   note('同步繁忙，'+err.retry+' 秒后自动重试。请先保留本机记录。')
   retryAt=Date.now()+err.retry*1000
   clearTimeout(timer);timer=setTimeout(sync,err.retry*1000+100);return
  }
  if(peer&&['full','size'].includes(err.message)){
   status('容量不足',true);note('存档已达上限，新记录暂留本机。请在学情页导出备份。');return
  }
  status(persistent?'已存本机':'重试同步',true)
  note((persistent?'暂未同步，已保存在本机。':'同步和本机保存均未成功，请勿退出。')+'网站可访问后会自动重试。')
 }finally{running=false;if(again){again=false;setTimeout(sync,80)}}
}
function pauseStale(){
 stale=true;clearTimeout(timer)
 status('请刷新',true)
 const draft=Array.from(document.querySelectorAll('#focus textarea,#focus .blanks input'),e=>e.value).join('\n')
 $('#focus').inert=true
 if(dock.open)dock.close()
 modal('已在其他标签页练习', '<p>此页已暂停，请在最近使用的标签页继续。</p>'+(draft?'<label>刷新前可复制此页草稿<textarea readonly rows="4">'+esc(draft)+'</textarea></label>':'')+'<button class="go" onclick="refreshSession()">刷新进度</button>')
}
function refreshSession(){location.reload()}
document.addEventListener('click',e=>{
 if(stale&&!dock.contains(e.target)){e.preventDefault();e.stopImmediatePropagation();pauseStale()}
},true)
function manualSync(){dock.close();if(stale)refreshSession();else sync()}
window.addEventListener('storage',e=>{if(e.key===authName||e.key===null||e.key===schema&&e.newValue===null){stale=true;clearTimeout(timer);location.reload();return}if(e.key===schema&&e.newValue){
 if(e.newValue===lastStored)return
 const incoming=JSON.parse(e.newValue)
 if(incoming.revision===revision&&incoming.cursor===cursor&&!incoming.pending?.length&&JSON.stringify(incoming.st)===JSON.stringify(store)&&!pending.length){lastStored=e.newValue;return}
 if(!pending.length&&revision===acked&&document.hidden){stale=true;clearTimeout(timer);return}
 pauseStale()
}})
window.addEventListener('online',sync)
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&stale&&!pending.length&&revision===acked)refreshSession();else if(!document.hidden||pending.length||revision!==acked)sync()})
setInterval(()=>{if(!document.hidden&&access)sync()},peer?55000:30000)
// A filter change or a background sync should not send the reader back to the top.
function refreshView(render){
 const pane=$('#roomScroll'),top=pane.scrollTop,focus=document.activeElement?.id
 const list=$('.indexBank'),offset=list?.scrollTop,expanded=$('#bList details')?.open
 const open=[...document.querySelectorAll('#focus details[open]:not(#bList details)')].map(d=>d.querySelector('summary')?.textContent)
 render()
 if(expanded&&$('#bList details'))$('#bList details').open=true
 if(offset&&$('.indexBank'))$('.indexBank').scrollTop=offset
 for(const d of document.querySelectorAll('#focus details'))if(open.includes(d.querySelector('summary')?.textContent))d.open=true
 if(focus)document.getElementById(focus)?.focus({preventScroll:true})
 pane.scrollTop=top
}
function mount(body,view){
 $('#focus').innerHTML=body
 for(let b of document.querySelectorAll('.tabs button'))b.classList.toggle('active',b.id===(view==='history'?'history':store.filter.scope==='wrong'?'errors':'practice'))
 $('#roomScroll').scrollTo(0,0);setRemote()
}
function welcome(done,wrong,due){
 return `<div class="hero"><div class="intro"><div class="eyebrow"><i></i>微机原理与接口技术</div><h1>今天练哪一章？</h1>
 <div class="heroStats"><button onclick="Studio.filter('all',0,'done')"><span>已练</span> <b>${done}</b> / 360</button><button onclick="Studio.filter('all',0,'wrong')"><span>待重练</span> <b>${wrong}</b></button><button onclick="Studio.filter('all',0,'due')"><span>到期</span> <b>${due}</b></button></div>
 <div class="meter"><span style="width:${100*done/360}%"></span></div></div>${desk}</div>`
}
const stamp=at=>new Date(at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
function retryId(id){Studio.filter();Studio.start(id)}
function historyPage(){
 Studio.leave()
 fs.view='history'
 let stats=Object.entries(store.log),done=stats.length,total=stats.reduce((t,[,r])=>t+r.n,0)
 let rows=chapters.slice(1).map((c,i)=>{
 const a=stats.filter(([k])=>questions.get(k)?.ch===i+1),good=a.filter(([,r])=>!r.redo).length
 return `<div class="chapter"><button class="plain" onclick="Studio.filter('all',${i+1})">${c}</button><div class="meter"><span style="width:${100*good/(a.length||1)}%"></span></div><span>${good} / ${a.length}</span></div>`
 }).join('')
 let recent=withPending(historyRows).slice(-40).reverse().map(e=>{
 let q=questions.get(e.qid)
 let ans=q.options?(q.options[e.choice]||'未选择').replace(/<\/?(?:code|sub|sup|strong)>/gi,''):e.answer.join('　')
 return `<details class="log"><summary>${e.qid}　${e.solo?'独立通过':e.skip?'看过解析':e.ok?'有提示':'待重练'}　<small>${stamp(e.at)}</small></summary><p class="ans">${esc(q.stem.replace(/<\/?(?:code|sub|sup|strong)>/g,''))}</p><b>当时的作答</b><pre>${esc(ans||'未作答')}</pre><button onclick="retryId('${e.qid}')">重新做一遍</button></details>`
 }).join('')
 mount(`<div class="studio"><div class="eyebrow"><i></i>学习记录</div><h1>已经练过 ${done} 道题</h1><p>累计提交 ${total} 次。下表按各题最近一次表现统计，显示独立通过数 / 已练题数。</p><section class="work">${rows}</section><div class="row"><button class="go" onclick="Studio.filter('all',0,'wrong')">重练错题</button><button onclick="Studio.filter('all',0,'fav')">我的收藏</button><button onclick="Studio.filter('all',0,'due')">到期复习</button></div><section class="work"><h2>最近作答</h2>${recent||'<p>还没有作答记录。先选三道题试试。</p>'}</section><details><summary>复习数据与 GPT</summary><p>这里显示最近 40 次记录。简答按要点自评，代码通过样例不代表所有输入都正确。</p><p>${peer?'作答和收藏在浏览器加密后同步。导出文件是可读明细，含你提交的内容，请自行保管。':access?'作答写入个人私有 GitHub，复习摘要约每两小时更新。请 GPT 读取 ClayAllan/micro-study 的 COACH.md 和 progress/summary.md，分析薄弱点，再给一道不带答案的变式。':'未配对时，进度只保存在当前浏览器中，可导出最近 1800 条作答交给 GPT 分析。'}</p><button onclick="downloadLog()">导出已提交记录</button></details></div>`,'history')
}
async function downloadLog(){
 try{
 if(access&&!navigator.onLine)throw Error('offline')
 let after=0,all=[]
 if(!access)all=historyRows.slice(-1800)
 if(peer){
  let more=true
  while(more){
   const r=await peer.call('export',{after})
   if(!Array.isArray(r.events)||r.more&&!r.events.length)throw Error()
   all.push(...r.events.filter(e=>e.kind==='attempt'))
   after=r.events.at(-1)?.seq??after;more=r.more
  }
 }
 while(access&&!peer){
 let batch=await rpc('export',{after},access)
 if(!Array.isArray(batch))throw Error()
 all.push(...batch)
 if(batch.length<60)break
 after=batch.at(-1).seq
 }
 saveLog(withPending(all),'attempts.jsonl')
 }catch{
  const local=withPending(historyRows)
  if(!local.length){note('导出失败，请联网后重试。');return}
  modal('暂时无法取得完整记录','<p>可以先备份本机可用的 '+local.length+' 条作答，包含待同步记录。云端历史可能不全，联网后请重新导出。文件是可读明细，请自行保管。</p><button class="go" id="exportLocal">下载本机备份</button>')
  $('#exportLocal').onclick=()=>{saveLog(local,'attempts-local.jsonl');dock.close()}
 }
}
function saveLog(all,name){
 let a=document.createElement('a')
 a.href=URL.createObjectURL(new Blob([all.map(x=>JSON.stringify(x)+'\n').join('')],{type:'application/x-ndjson'}))
 a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),6000)
}
