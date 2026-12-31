'use strict'
// The pairing code stays in this browser. Use different HKDF outputs for the
// server capability, the local cache namespace and the non-exportable AES key.
const peers=(()=>{
 const enc=new TextEncoder(),dec=new TextDecoder('utf-8',{fatal:true})
 const b64=bytes=>btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
 const raw=s=>Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')),x=>x.charCodeAt(0))
 const valid=s=>/^S1\.[A-Za-z0-9_-]{43}$/.test(s)&&b64(raw(s.slice(3)))===s.slice(3)
 const create=()=> 'S1.'+b64(crypto.getRandomValues(new Uint8Array(32)))
 const derive=async code=>{
  if(!valid(code))throw Error('code')
  const api=crypto.subtle
  const material=await api.importKey('raw',raw(code.slice(3)),'HKDF',false,['deriveKey','deriveBits'])
  const params=usage=>({name:'HKDF',hash:'SHA-256',salt:enc.encode('micro-study-room/friends-v1'),info:enc.encode(usage)})
  const bytes=async usage=>b64(new Uint8Array(await api.deriveBits(params(usage),material,256)))
  const key=await api.deriveKey(params('record'),material,{name:'AES-GCM',length:256},false,['encrypt','decrypt'])
  const capability=await bytes('access'),namespace=await bytes('cache')
  const algorithm=(id,iv)=>({name:'AES-GCM',iv,additionalData:enc.encode('study-v1:'+id)})
  async function wrap(e){
   const iv=crypto.getRandomValues(new Uint8Array(12))
   const data=enc.encode(JSON.stringify(e))
   if(data.length>49000)throw Error('size')
   const cipher=await api.encrypt(algorithm(e.id,iv),key,data)
   const packed=new Uint8Array(12+cipher.byteLength)
   packed.set(iv);packed.set(new Uint8Array(cipher),12)
   return {id:e.id,box:b64(packed)}
  }
  async function unwrap({id,box,seq}){
   const packed=raw(box)
   const data=await api.decrypt(algorithm(id,packed.slice(0,12)),key,packed.slice(12))
   const event=JSON.parse(dec.decode(data))
   if(event.id!==id||!['favorite','attempt'].includes(event.kind)||!questions.has(event.qid))throw Error('invalid')
   return {...event,seq}
  }
  async function call(op,payload={}){
   const data=await rpc('peer_'+op,payload,capability)
   if(data.busy)throw Object.assign(Error('busy'),{retry:Math.max(3,Math.min(300,Number(data.retry)||20))})
   if(data.full)throw Error('full')
   if(data.events){
    let offset=payload.since??payload.after
    if(data.events.some(e=>e.seq!==++offset))throw Error('invalid')
    data.events=await Promise.all(data.events.map(unwrap))
   }
   return data
  }
  return {namespace,call,sync:async(since,batch)=>{
   const events=await Promise.all(batch.map(wrap))
   return {others:[],accepted:null,...await call('sync',{since,events})}
  }}
 }
 return {valid,create,derive}
})()
