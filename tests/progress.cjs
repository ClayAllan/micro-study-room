/* Run with node tests/progress.cjs. Synthetic events only, no external connections. */
const {readFileSync}=require('node:fs')
const {join}=require('node:path')
const vm=require('node:vm')
const assert=require('node:assert/strict')
const {webcrypto}=require('node:crypto')

const listeners={},cache=new Map()
const sandbox=vm.createContext({
  assert,bank:[{id:'Q001'}],peer:null,access:'test',authName:'auth',crypto:webcrypto,
  document:{querySelector:()=>({dataset:{}}),querySelectorAll:()=>[],addEventListener(){}},
  window:{addEventListener(name,fn){listeners[name]=fn}},
  localStorage:{getItem:k=>cache.get(k)??null,setItem:(k,v)=>cache.set(k,v)},
  navigator:{onLine:true},setTimeout(){},clearTimeout(){},setInterval(){},listeners,
  rpc:async()=>[]
})
vm.runInContext(readFileSync(join(__dirname,'../frontend/client.js'),'utf8'),sandbox)
const check=vm.runInContext(`
(async()=>{
  const result=(day,solo)=>({at:'2026-12-'+day+'T01:00:00Z',qid:'Q001',answer:[day],solo})
  let log=attemptStats(null,result(31,true))
  log=attemptStats(log,result(29,true))
  assert.equal(log.level,2)
  log=attemptStats(log,result(30,false))
  assert.equal(log.level,1)
  assert.equal(log.redo,false)
  assert.equal(log.n,3)
  assert.equal(log.answer[0],31)
  assert.equal(log.due,Date.parse('2027-01-01T00:00:00+08:00'))

  // A newer tap wins even if the acknowledgement for the first tap is delayed.
  let resolve
  rpc=()=>new Promise(done=>{resolve=done})
  enqueue('favorite',{qid:'Q001',value:true})
  const sent=sync()
  enqueue('favorite',{qid:'Q001',value:false})
  resolve({events:[{...pending[0],seq:1}],others:[],more:false})
  await sent
  assert.equal(store.fav.Q001,false)
  assert.equal(pending.length,1)
  const e={...result(31,true),id:'recent',kind:'attempt'}
  pending.push(e)
  rpc=async()=>[]
  let exported
  saveLog=rows=>{exported=rows}
  await downloadLog()
  assert.equal(exported.length,1)
  assert.equal(exported[0].id,e.id)
  assert.equal(withPending([e]).length,1)

  // A stale guest tab must not overwrite a favorite in a different tab.
  access='';pending=[]
  const other=JSON.parse(lastStored)
  other.st.fav.Q001=true
  document.hidden=true
  listeners.storage({key:schema,newValue:JSON.stringify(other)})
  assert.equal(stale,true)
})()
`,sandbox)
check.then(()=>console.log('Chronology, retry, export and tab isolation: OK'))
