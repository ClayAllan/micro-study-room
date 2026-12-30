'use strict'
let bank,desk,initialKey,ready=false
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
  el.src=file;el.onload=resolve;el.onerror=reject;document.body.appendChild(el)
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
  for(const x of ['client.js','pair.js','studio.js'])await load(x)
  Studio.home()
  connect()
 }catch{document.querySelector('#message').textContent='页面加载失败，请刷新后重试。'}
})
send('componentReady',{apiVersion:1})
