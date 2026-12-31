'use strict'
let bank,desk,initialKey,allowPeers,peer=null,ready=false,invitation=''
const authName='micro.study.personal.v3'
let access=''
const pendingCalls=new Map()
let tail=Promise.resolve()
function send(type,data={}){
 parent.postMessage({isStreamlitMessage:true,type:'streamlit:'+type,...data},location.origin)
}
function rpc(op,payload,key){
 const call=()=>new Promise((resolve,reject)=>{
  const id=crypto.randomUUID()
  const timer=setTimeout(()=>{pendingCalls.delete(id);reject(Error('offline'))},35000)
  pendingCalls.set(id,(data)=>{
   clearTimeout(timer)
   if(data?.unavailable||data?.invalid)reject(Error('unavailable'))
   else resolve(data)
  })
  send('setComponentValue',{value:{id,op,payload,key},dataType:'json'})
 })
 const result=tail.then(call,call)
 tail=result.catch(()=>{})
 return result
}
function load(file){
 return new Promise((resolve,reject)=>{
  const el=document.createElement('script')
  el.src=file+'?v=6';el.onload=resolve;el.onerror=reject;document.body.appendChild(el)
 })
}
window.addEventListener('message',async e=>{
 if(e.source!==parent||e.origin!==location.origin||e.data?.type!=='streamlit:render')return
 const args=e.data.args,r=args.reply
 if(r&&pendingCalls.has(r.id)){pendingCalls.get(r.id)(r.data);pendingCalls.delete(r.id)}
 if(ready)return
 ready=true;bank=args.bank;desk=args.desk;initialKey=args.initial_key
 send('setFrameHeight',{height:Math.max(540,window.innerHeight)})
 try{
  allowPeers=args.allow_peers
  if(allowPeers&&/^[0-9a-f]{32}$/.test(args.invite))invitation=args.invite
  await load('peers.js')
  try{access=localStorage.getItem(authName)||''}catch{}
  if(initialKey){access=initialKey;try{localStorage.setItem(authName,access)}catch{}}
  if(peers.valid(access)&&allowPeers)peer=await peers.derive(access)
  else if(!/^[a-zA-Z0-9_-]{32}$/.test(access))access=''
  for(const x of ['client.js','pair.js','studio.js'])await load(x)
  Studio.home()
  connect()
 }catch{document.querySelector('#message').textContent='页面加载失败，请刷新后重试。'}
})
send('componentReady',{apiVersion:1})
