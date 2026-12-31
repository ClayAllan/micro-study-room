function connect(){
 if(access){
  sync()
  if(peer&&sessionStorage.getItem('micro.new')===peer.namespace){
   sessionStorage.removeItem('micro.new')
   pairMenu(true)
  }
 }else status(persistent?'本机 · 配对':'未保存',!persistent)
}
function setError(s){
 const el=$('#pairMsg')
 if(el)el.textContent=s
 else note(s)
}
function failure(err){
 if(err.message==='full')return '试用名额已满。仍可在本机练习，已有配对码可直接连接。'
 if(err.retry)return '现在开通的人较多，请 '+err.retry+' 秒后再试。'
 return '暂时无法连接。请检查网络并重试，本机记录没有上传。'
}
let pairing=false
function activate(key,created){
 if(localStorage.getItem(authName)!== (access||null))throw Error('stale')
 if(created)sessionStorage.setItem('micro.new',created.namespace)
 localStorage.setItem(authName,key)
 sessionStorage.removeItem('micro.enroll')
 stale=true;clearTimeout(timer)
 location.reload()
}
async function join(){
 if(pairing)return
 const key=$('#pairIn').value.trim()
 if(allowPeers&&key.startsWith(inviteURL)&&/^[0-9a-f]{32}$/.test(key.slice(inviteURL.length))){
  invitation=key.slice(inviteURL.length);newAccount();return
 }
 const friend=allowPeers&&peers.valid(key)
 if(!friend&&!/^[A-Za-z0-9_-]{32}$/.test(key)){setError('请粘贴完整配对码，保留开头的标记。');return}
 pairing=true;setError('正在验证…')
 try{
  const result=friend?await (await peers.derive(key)).call('pair'):await rpc('pair',{},key)
  if(!result.ok){setError('未找到此进度，请核对配对码。');return}
  activate(key)
 }catch(err){setError(failure(err))}finally{pairing=false}
}
const inviteURL='https://micro-study-room.streamlit.app/?join='
async function shareInvite(){
 if(peer||!access)return
 const out=$('#inviteOut')
 try{
  const res=await rpc('invite',{},access)
  if(!/^[0-9a-f]{32}$/.test(res.invite))throw Error()
  const link=inviteURL+res.invite
  try{await navigator.clipboard.writeText(link);$('#share').textContent='已复制朋友邀请链接'}
  catch{out.hidden=false;out.value=link;out.select()}
 }catch{setError('暂时无法生成邀请，请稍后再试。')}
}
function newAccount(){
 if(access||!allowPeers||pairing)return
 modal('开启个人同步',`<p>每人一份独立进度。换设备时输入自己的配对码，无需注册账号。</p>
 <p>开启后，浏览器会把新提交的作答、得分和收藏加密，存到站主的私有 GitHub 仓库。草稿只留本机。已有本机作答不会自动上传。</p>
 <p class="fine">站主能看到密文大小、数量和更新时间。Git 历史可能保留旧密文。请勿填写个人隐私。配对码可读写这份进度，丢失后无法代找。</p>
 <p class="fine">限 12 份试用存档。已有配对码请直接连接，避免重复占用名额。</p>
 <div class="row"><button class="go" id="makePeer" onclick="enroll()">同意并生成配对码</button><button onclick="pairMenu()">返回</button></div><p id="pairMsg" role="status"></p>`)
}
async function enroll(){
 if(access||!allowPeers||pairing)return
 pairing=true;setError('正在开通…')
 try{
  if(localStorage.getItem(authName)){location.reload();return}
  const key=sessionStorage.getItem('micro.enroll')||peers.create()
  sessionStorage.setItem('micro.enroll',key)
  localStorage.setItem('micro.check','1');localStorage.removeItem('micro.check')
  const codec=await peers.derive(key)
  const result=await codec.call('create',{invite:invitation})
  if(result.invitation){setError('此邀请已失效，请向站主索取新链接。');return}
  if(!result.ok)throw Error('unavailable')
  activate(key,codec)
 }catch(err){setError(failure(err))}finally{pairing=false}
}
async function copyCode(){
 try{await navigator.clipboard.writeText(access);$('#copy').textContent='已复制，请只发给自己的设备'}
 catch{$('#pairOut').hidden=false;$('#pairOut').value=access;$('#pairOut').select()}
}
function disconnect(){
 if(stale||localStorage.getItem(authName)!==access)return refreshSession()
 const latest=JSON.parse(localStorage.getItem(schema)||'{}')
 if(pending.length||latest.pending?.length||acked!==revision||running)return setError('请等同步完成后再断开。')
 if(!confirm('断开将清除此浏览器的个人缓存和草稿，云端记录保留。请确认已保存配对码，丢失后无法找回。'))return
 stale=true;clearTimeout(timer)
 localStorage.removeItem(schema);localStorage.removeItem(authName);location.reload()
}
function pairMenu(created=false){
 if(!access||statusBtn.textContent==='重新配对'){
  modal('同步个人进度',`<p>默认只存本机，直接练习无需登录。</p>
  ${allowPeers&&!access?(invitation?'<button class="go" onclick="newAccount()">首次使用，开启个人同步</button><h3>已有进度</h3>':'<p class="fine">新建存档请打开站主发来的朋友邀请链接，或在下方粘贴完整邀请链接。已有进度请使用自己的配对码。</p>'):''}
  <label>配对码<input type="password" id="pairIn" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="粘贴个人配对码"></label>
  <div class="row"><button class="go" onclick="join()">连接个人进度</button><button onclick="dock.close()">继续练习</button></div><p id="pairMsg" role="status"></p><p class="fine">换设备时在原设备点「已同步」复制配对码。连接后，可自行合并配对前的本机作答。</p>`)
  return
 }
 modal(created?'请保存你的配对码':peer?'独立存档 · '+peer.namespace.slice(0,6):'个人进度',`<p>${peer?'已提交的作答和收藏会加密同步。草稿和未完成题序仅存在本机。':'作答和收藏写入你的私人 GitHub 学情记录。同一服务运行期间可接续草稿。'}换设备前请等「已同步」。</p>
 <div class="row"><button class="go" id="copy" onclick="copyCode()">复制个人配对码</button><button onclick="manualSync()">立即同步</button></div><input readonly hidden id="pairOut" aria-label="配对码">
 <p>在另一设备点「本机 · 配对」，粘贴配对码即可。请单独保管，勿发给别人。共用设备离开前请断开。${peer?'所有设备都丢失此码后，无法找回存档。':''}</p><p id="pairMsg" role="status"></p>
 ${peer?'':'<section class="invite"><h3>邀请朋友独立练习</h3><p>只发下面的链接，别发上面的个人配对码。持链接的人可创建新存档，无法打开你的进度。</p><button id="share" onclick="shareInvite()">复制朋友邀请链接</button><input readonly hidden id="inviteOut" aria-label="朋友邀请链接"></section>'}
 <details><summary>本机记录与断开</summary><p>仅合并配对前本人作答。原记录仍保留在本机，重复合并会去重。</p><button onclick="importLocal()">合并本机作答</button><p id="importStatus"></p><button onclick="disconnect()">断开此设备</button></details>`)
}
function importLocal(){
 const local=JSON.parse(localStorage.getItem('micro.study.local.v2')||'{}')
 const rows=local.history||[]
 if(!rows.length){$('#importStatus').textContent='没有未配对期间的作答。';return}
 if(!confirm('将 '+rows.length+' 条本机作答合并到此配对码的云端记录？仅在确定是你本人作答时继续。'))return
 for(const r of rows){
  const {seq,...e}=r
  if(e.kind==='attempt'&&questions.has(e.qid)&&!pending.some(x=>x.id===e.id))pending.push(e)
 }
 dock.close();save();sync()
}
