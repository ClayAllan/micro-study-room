function connect(){
 if(access)sync()
 else status('本机 · 配对')
}
async function join(){
 const key=$('#pairIn').value.trim()
 if(!/^[A-Za-z0-9_-]{32}$/.test(key)){$('#pairMsg').textContent='请粘贴电脑上复制的完整配对码。';return}
 $('#pairMsg').textContent='正在验证…'
 try{
  const r=await rpc('pair',{},key)
  if(!r.ok){$('#pairMsg').textContent='配对码无效。';return}
  localStorage.setItem(authName,key)
  location.reload()
 }catch{$('#pairMsg').textContent='个人同步暂不可用，请检查网络或站点配置。本机记录未上传。'}
}
async function copyCode(){
 try{await navigator.clipboard.writeText(access);$('#copy').textContent='已复制，请只发给自己的设备'}
 catch{$('#pairOut').hidden=false;$('#pairOut').value=access;$('#pairOut').select()}
}
function disconnect(){
 if(pending.length||acked!==revision)return note('请等同步完成后再断开。')
 if(!confirm('清除此浏览器中的配对与个人缓存？GitHub 中已提交的作答会保留。'))return
 localStorage.removeItem(authName);localStorage.removeItem(schema);location.reload()
}
function pairMenu(){
 if(!access||statusBtn.textContent==='重新配对'){
  modal('同步个人进度',`<p>打开网页就能练，默认只存本机。站点主人可从已配对的电脑复制配对码，在新设备输入一次。</p><label>配对码<input type="password" id="pairIn" autocomplete="off" placeholder="粘贴个人配对码"></label><div class="row"><button class="go" onclick="join()">连接个人进度</button><button onclick="dock.close()">继续练习</button></div><p id="pairMsg"></p><p>配对前的作答留在本机，连接后可以选择合并。</p>`)
  return
 }
 modal('个人进度',`<p>作答与收藏同步到你的私有 GitHub 仓库。草稿保存在浏览器，同一服务运行期间可在另一设备接续。切换前请等「已同步」。</p><button onclick="manualSync()">立即同步</button><h3>在手机上练习</h3><p>手机打开公开网页，点「本机 · 配对」粘贴配对码。配对码可以读写你的进度，只发给自己的设备。</p><button class="go" id="copy" onclick="copyCode()">复制个人配对码</button><input readonly hidden id="pairOut"><details><summary>本机记录与断开</summary><p>只合并本人在这台设备上配对前的作答。重复合并会去重。</p><button onclick="importLocal()">合并本机作答</button><p id="importStatus"></p><button onclick="disconnect()">断开此设备</button></details>`)
}
function importLocal(){
 const local=JSON.parse(localStorage.getItem('micro.study.local.v2')||'{}')
 const rows=local.history||[]
 if(!rows.length){$('#importStatus').textContent='没有未配对期间的作答。';return}
 if(!confirm('将 '+rows.length+' 条本机作答合并进个人记录并归档到私有 GitHub？仅在确定是你本人作答时继续。'))return
 for(const r of rows){
  const {seq,...e}=r
  if(e.kind==='attempt'&&questions.has(e.qid)&&!pending.some(x=>x.id===e.id))pending.push(e)
 }
 dock.close();save();sync()
}
