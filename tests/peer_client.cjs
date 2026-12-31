/* Node 20+, no network calls or real credentials. */
const fs=require('node:fs')
const assert=require('node:assert/strict')
const vm=require('node:vm')
const {webcrypto,randomUUID}=require('node:crypto')
const {join}=require('node:path')
let packets=[],last
const context=vm.createContext({
 crypto:webcrypto,TextEncoder,TextDecoder,btoa,atob,
 questions:new Set(['S000']),
 rpc:async(op,payload,token)=>{
  last={op,payload,token}
  if(payload.events?.length)packets=payload.events.map((e,i)=>({...e,seq:i+1}))
  return {events:packets,more:false}
 }
})
const client=vm.runInContext(fs.readFileSync(join(__dirname,'../frontend/peers.js'),'utf8')+'\npeers',context)
async function test(){
 const code=client.create()
 assert(client.valid(code))
 assert(!client.valid(code.slice(1)))
 const a=await client.derive(code),b=await client.derive(code),c=await client.derive(client.create())
 assert.equal(a.namespace,b.namespace)
 assert.notEqual(a.namespace,c.namespace)
 const id=randomUUID(),e={id,qid:'S000',kind:'attempt',answer:['答题记录 Ω'],at:new Date().toISOString()}
 await a.sync(0,[e])
 const wire=JSON.stringify(last)
 assert(!wire.includes('答题记录')&&!wire.includes(code)&&!wire.includes('S000'))
 assert.equal(last.token.length,43)
 assert.notEqual(last.token,a.namespace)
 const first=packets[0].box
 assert.equal((await b.sync(0,[])).events[0].answer[0],e.answer[0])
 await a.sync(0,[e])
 assert.notEqual(first,packets[0].box)
 await assert.rejects(c.sync(0,[]))
 packets[0].id=randomUUID()
 await assert.rejects(b.sync(0,[]))
 packets[0].id=id
 packets[0].box=first.substring(0,30)+(first[30]==='a'?'b':'a')+first.substring(31)
 await assert.rejects(b.sync(0,[]))
 console.log('Pairing, independent storage, encrypted round trip, wrong recipient and changed records: OK')
}
test().catch(e=>{console.error(e.name);process.exitCode=1})
