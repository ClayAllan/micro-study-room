const Studio=(()=>{
// Small bounded Cortex-M arithmetic and read-only data subset. No host code execution.
function assemble(source){
 const ops=[], labels=new Map(), ids=/^[A-Z_]\w*$/
 const base='MOV|MVN|ADD|SUB|RSB|MUL|AND|BIC|ORR|EOR|LSL|LSR|ASR'
 const arith=new RegExp('^('+base+')(S?)$')
 const branch=/^B(EQ|NE|HI|LS|CS|CC|HS|LO|GE|LT|GT|LE|MI|PL|VS|VC|AL)?$/
 const known=op=>arith.test(op)||branch.test(op)||/^(CMP|CMN|TST|BX|LDRB?|LDRH|LDRSB|LDRSH|UXTB|UXTH|SXTB|SXTH|NOP)$/.test(op)
 const error=(line,msg)=>{throw Error('第 '+line+' 行 · '+msg)}
 if(source.length>6000)throw Error('练习区只支持 6000 字符以内的程序。')
 source.split(/\r?\n/).forEach((raw,i)=>{
   let s=raw.normalize('NFKC').split(/;|\/\//)[0].trim().toUpperCase().replace(/\.(W|N)\b/,'')
   if(!s||/^(ENDP?|END|THUMB|AREA|EXPORT|ALIGN|PRESERVE8|ENTRY|\.TEXT|\.THUMB|\.SYNTAX|\.GLOBAL)\b/.test(s))return
   const line=i+1
   const label=s.match(/^([A-Z_]\w*)\s*:\s*|^([A-Z_]\w*)(?:\s+|$)/)
   if(label&&(label[1]||!known(label[2]))){
     let name=label[1]||label[2],rest=s.slice(label[0].length).trim()
     if(rest && rest!=='PROC' && !known(rest.split(/\s/)[0]))error(line,'暂不识别 '+name+'，可查看支持的指令')
     if(labels.has(name))error(line,'重复标号 '+name)
     labels.set(name,ops.length);s=rest
     if(!s||s==='PROC')return
   }
   const op=s.split(/\s/)[0]
   if(!known(op))error(line,'暂不支持 '+op)
   let t=s.slice(op.length).trim(),args=t?t.split(/\s*,\s*/):[]
   const reg=x=>/^R[0-3]$/.test(x)?+x[1]:error(line,'这里需要 R0 到 R3')
   const value=x=>{
     if(/^R[0-3]$/.test(x))return {r:reg(x)}
     if(!/^#-?(0X[A-F0-9]+|\d+)$/.test(x))error(line,'请使用寄存器或带 # 的立即数')
     let n=x.includes('-')?-Number(x.slice(2)):Number(x.slice(1))
     if(n < -2147483648||n>4294967295)error(line,'常量超出 32 位')
     return {n}
   }
   const size=n=>{if(args.length!==n)error(line,op+' 需要 '+n+' 个操作数')}
   const u={op,line}
   if(branch.test(op)){size(1);u.label=t}
   else if(op==='BX'){if(t!=='LR')error(line,'请使用 BX LR 返回')}
   else if(op==='NOP')size(0)
   else if(op.startsWith('LDR')){
     let m=t.replace(/\s/g,'').match(/^(R[0-3]),\[(R[0-3])(?:,(#-?(?:0X[\dA-F]+|\d+)|R[0-3]))?\](!|,#-?(?:0X[\dA-F]+|\d+))?$/)
     if(!m||m[3]&&m[4]?.startsWith(','))error(line,'访存写法请参照 LDRB R2,[R0],#1')
     u.dst=reg(m[1]);u.base=reg(m[2]);u.off=value(m[3]||'#0');u.write=m[4]==='!'?u.off:m[4]?value(m[4].slice(1)):null
     if(u.write&&u.base===u.dst)error(line,'写回寄存器不能同时用作目标')
   }else if(/^(CMP|TST|CMN)$/.test(op)){size(2);u.a={r:reg(args[0])};u.b=value(args[1]);u.flags=true}
   else{
     const ar=op.match(arith);u.op=ar?ar[1]:op;u.flags=!!ar?.[2]
     u.dst=reg(args[0])
     if(/^(MOV|MVN|UXTB|SXTB|UXTH|SXTH)$/.test(u.op)){size(2);u.a=value(args[1]);u.b={n:0}}
     else{
       if(args.length===2)args.splice(1,0,args[0]);size(3)
       u.a={r:reg(args[1])};u.b=value(args[2])
       if(u.op==='MUL'&&u.b.n!==undefined)error(line,'MUL 的乘数请放入寄存器')
     }
   }
   ops.push(u)
 })
 for(const u of ops)if(u.label!==undefined){
   if(!ids.test(u.label)||!labels.has(u.label))error(u.line,'找不到标号 '+u.label)
   u.target=labels.get(u.label)
 }
 if(!ops.some(u=>u.op==='BX'))throw Error('需要用 BX LR 返回。')
 return ops
}
function emulate(ops,test){
 const r=test.regs.map(v=>v>>>0),mem=test.mem||[],read=x=>x.r===undefined?x.n>>>0:r[x.r]
 let pc=0,N=false,Z=false,C=false,V=false,flagged=false,trace=[]
 for(let step=0;step<3000;step++){
   let u=ops[pc++]
   if(!u)throw Error('走到了代码末尾，请检查返回路径。')
   let {op,line}=u,a=u.a?read(u.a):0,b=u.b?read(u.b):0,x,carry=C,overflow=V
   const fail=m=>{throw Error('第 '+line+' 行 · '+m)}
   if(trace.length<36)trace.push([line,...r])
   if(op==='BX')return {out:r[0],trace,steps:step+1}
   if(op==='NOP')continue
   if(u.target!==undefined){
     const cond=op.slice(1)||'AL'
     if(cond!=='AL'&&!flagged)fail('条件跳转前需要比较或设置标志')
     if(({AL:true,EQ:Z,NE:!Z,HI:C&&!Z,LS:!C||Z,HS:C,LO:!C,CS:C,CC:!C,MI:N,PL:!N,VS:V,VC:!V,GE:N===V,LT:N!==V,GT:!Z&&N===V,LE:Z||N!==V})[cond])pc=u.target
     continue
   }
   if(op.startsWith('LDR')){
     const len=op.endsWith('B')?1:op.endsWith('H')?2:4
     const addr=(r[u.base]+read(u.off))>>>0,pos=addr-0x20000000
     if(pos<0||pos+len>mem.length)fail('读取越界 0x'+addr.toString(16).toUpperCase()+'，检查长度、步长和空数组')
     x=0;for(let i=0;i<len;i++)x|=mem[pos+i]<<(8*i)
     if(op.startsWith('LDRS'))x=x<<(32-len*8)>>(32-len*8)
     if(u.write)r[u.base]=(r[u.base]+read(u.write))>>>0
   }else switch(op){
     case 'MOV':x=a;break
     case 'MVN':x=~a;break
     case 'UXTB':x=a&255;break
     case 'SXTB':x=a<<24>>24;break
     case 'UXTH':x=a&65535;break
     case 'SXTH':x=a<<16>>16;break
     case 'CMP':case 'SUB':case 'RSB':
       if(op==='RSB')[a,b]=[b,a]
       x=a-b;carry=a>=b;overflow=((a^b)&(a^x))<0;break
     case 'CMN':case 'ADD':x=a+b;carry=x>0xffffffff;overflow=(~(a^b)&(a^x))<0;break
     case 'MUL':x=Math.imul(a,b);break
     case 'TST':case 'AND':x=a&b;break
     case 'ORR':x=a|b;break
     case 'EOR':x=a^b;break
     case 'BIC':x=a&~b;break
     case 'LSL':case 'LSR':case 'ASR':
       if(u.b.r!==undefined)b&=255
       else if(op==='LSL'?b>31:b<1||b>32)fail('移位立即数超出范围')
       if(!b){x=a;break}
       if(op==='LSL'){carry=b<=32&&!!(a>>>(32-b)&1);x=b>=32?0:a<<b}
       else {carry=b>32?op==='ASR'&&!!(a>>>31):!!(a>>>(b-1)&1);x=op==='ASR'?a>>Math.min(b,31):b>=32?0:a>>>b}
       break
     default:fail('该指令暂不支持')
   }
   if(u.flags){flagged=true;N=(x|0)<0;Z=(x>>>0)===0;C=carry;V=overflow}
   if(u.dst!==undefined)r[u.dst]=x>>>0
 }
 throw Error('执行达到 3000 步，已停止。检查循环出口、计数和分支。')
}
function runCode(src,q){
 let ops
 try{ops=assemble(src)}catch(e){return {error:e.message}}
 const rows=q.tests.map(t=>{try{return emulate(ops,t)}catch(e){return {error:e.message}}})
 return {rows,pass:rows.every((v,i)=>!v.error&&v.out===(q.tests[i].out>>>0))}
}

function rich(str){
  return str.replace(/&(?!(?:lt|gt|amp|quot|#39);)/g,"&amp;").replace(/<(?!\/?(?:strong|code|sub|sup)>)/gi,"&lt;");
}
function signalPlot(id){
  const spi=id==="Q289";
  if(!spi && id!=="Q291")return "";
  const label=spi?"SPI 时钟空闲为高，片选有效后在第二、第四个边沿采样。":"I²C 时钟高电平期间，数据在 A 下降，在 B 上升。中间省略数据位。";
  const traces=spi?
   '<path d="M46 22H68V42H260V22H288 M46 76H96V98H138V76H180V98H222V76H288"/>'+
   '<path class="guide" d="M138 54V106M222 54V106"/><circle cx="138" cy="87" r="4"/><circle cx="222" cy="87" r="4"/>'+
   '<text x="138" y="64" text-anchor="middle">采样</text><text x="222" y="64" text-anchor="middle">采样</text>':
   '<path d="M46 23H116V43H151 M187 43H216V23H288 M46 76H81V98H128V76H151 M187 98H250V76H288"/>'+
   '<path class="guide" d="M81 13V107M250 13V107"/><circle cx="81" cy="87" r="4"/><circle cx="250" cy="87" r="4"/>'+
   '<text x="76" y="63">A</text><text x="245" y="63">B</text><text x="161" y="38">…</text><text x="161" y="93">…</text>';
  return '<svg class="pulse" viewBox="0 0 300 114" role="img" aria-label="'+label+'"><text x="7" y="36">'+(spi?"/CS":"SCL")+'</text><text x="7" y="91">'+(spi?"SCK":"SDA")+'</text>'+traces+'</svg>';
}
const solutionGrids={
 Q133:[["低有效信号","电平","含义"],["CE","0","选中芯片"],["OE","0","驱动数据线"],["WE","1","禁止写入"]],
 Q141:[["刷新对象","开始时刻"],["第 0 行","0 μs"],["第 1 行","7.8125 μs"],["第 0 行（下一轮）","2000 μs"]],
 Q146:[["地址","块号","块内偏移"],["0x125","0x12","5"],["0x135","0x13","5"]],
 Q183:[["数据阶段","HREADY","状态"],["第 1 拍","0","等待"],["第 2 拍","0","等待"],["第 3 拍","1","完成"]],
 Q281:[["编址单位","地址个数","位数"],["32 位字","256 K","18"],["字节","1024 K","20"]],
 Q026:[["地址","A","A+1","A+2","A+3"],["字节","00","00","08","41"]],
 Q060:[["指令","高 16 位","低 16 位"],["MOVT","8765","原低半字"],["MOVW","0000","1234"]],
 Q078:[["3 个字","最低地址","最高字首址","若写回，最终基址"],["IA","B","B+8","B+12"],["DB","B−12","B−4","B−12"]],
 Q106:[["对象","起始偏移","内容"],["首个字","0","9"],["末个字","16","2"],["Length","20","20 字节"]],
 Q109:[["数字","ASCII 码","在结果中"],["5","0x35","0x3500"],["9","0x39","0x0039"],["合并","—","0x3539"]],
 Q152:[["访问结果","次数","合计耗时"],["全部","10","76 ns"],["命中","9","36 ns"],["未命中","1","40 ns"]],
 Q174:[["时钟","SDA","驱动方"],["1 至 4","1 0 0 1","主机"],["5 至 8","0 1 1 0","主机"],["9","0（ACK）","从机"]],
 Q203:[["编码","抢占字段","子优先级"],["0x40","010","0"],["0x50","010","1"]],
 Q235:[["CNT 为 0 至 24 时的输出","全周期高电平拍数","高电平占比"],["输出高","25","25%"],["输出低","75","75%"]],
 Q238:[["上溢次数","累计时间","产生更新"],["1、2、3","0.5、1、1.5 ms","否"],["4","2 ms","是"]],
 Q312:[["部分","换算","编码贡献"],["整数","14 × 16","0x00E0"],["小数","0.0625 × 16","0x0001"],["合计","225","0x00E1"]],
 Q157:[["扩展","计算","电路结果"],["位宽","8 ÷ 4 = 2","两片同时选中"],["深度","64K ÷ 16K = 4","四组选一组"],["总片数","2 × 4 = 8","每片接 A0 至 A13"]],
 Q198:[["帧内偏移","保存内容"],["0、4、8、12 B","R0、R1、R2、R3"],["16、20 B","R12、原 LR"],["24、28 B","返回 PC、xPSR"]],
 Q249:[["指令","第 1 拍","第 2 拍","第 3 拍"],["I1","取指","译码","执行"],["I2","—","取指","译码"],["I3","—","—","取指"]],
 Q254:[["地址偏移","+0","+1","+2","+3"],["写入前","12","34","56","78"],["写入后","12","34","AB","78"]],
 Q260:[["时刻","PSP（十六进制）","MSP（十六进制）"],["线程","20001000","20002000"],["第一层","20000FE0","20002000"],["第二层","20000FE0","20001FE0"]],
 Q263:[["指令","结果","Z"],["CMP","7 − 7 = 0","1"],["ADDS","1 + 1 = 2","0"],["BEQ","不跳转","0"]],
 Q266:[["读操作","本次读地址","操作后 R0"],["LDRH","0x2000","0x2002"],["LDRB","0x2003","0x2002"]],
 Q271:[["位置","压入","弹出"],["新 SP","R1 = 11","R2 ← 11"],["新 SP + 4","R5 = 55","R3 ← 55"]],
 Q272:[["压栈方式","低地址","高地址"],["分两次","R5","R1"],["同一条","R1","R5"]],
 Q278:[["当前 SP 偏移","栈中内容"],["+0、+4、+8","保存的 R4、R5、R6"],["+12","保存的 LR"],["+16（原 SP）","第 5 个参数"],["+20","第 6 个参数"]],
 Q286:[["访问结果","占比","本次总耗时"],["命中","96%","3 ns"],["未命中","4%","3 + 50 = 53 ns"]],
 Q287:[["下标范围","缺失的下标","命中的下标"],["0 至 15","0","1 至 15"],["16 至 31","16","17 至 31"]],
 Q293:[["顺序","发送方","第 9 拍"],["地址 + 读","主机","从机 ACK"],["数据 1","从机","主机 ACK"],["数据 2","从机","主机 NACK"]],
 Q294:[["传输阶段","SCL 周期","累计时间"],["写寻址","9","90 μs"],["寄存器号","9","180 μs"],["重复起始后读寻址","9","270 μs"],["读取 3 字节","27","540 μs"]],
 Q295:[["顺序","发送方","正常应答方"],["地址 + 写","主机","从机"],["数据 1","主机","从机"],["数据 2","主机","从机"]],
 Q301:[["时刻","执行中","等待或被抢占"],["B 到达","A","B 等待"],["C 到达","C","A 暂停，B 等待"],["C 返回","A","B 等待"],["A 返回","B","无"]],
 Q305:[["操作","写入值","剩余挂起位"],["读出再或","0x44","无"],["直接写掩码","0x04","bit6"]],
 Q314:[["时刻","电平（初始为低）"],["0 ms","低"],["2 ms","高"],["4 ms","低，完成一个周期"]],
 Q315:[["CCR","高电平计数范围","占空比"],["250","0 至 249","25%"],["600","0 至 599","60%"]],
 Q318:[["对齐方式","位 15→0（十六进制）","恢复原码"],["左对齐","ABC0","右移 4 位"],["右对齐","0ABC","直接读取"]]
};
function solutionHTML(q){
  const table=solutionGrids[q.id];
  const parts=q.explanation.split("\n").map(s=>"<p>"+rich(s)+"</p>");
  if(table)parts.splice(1,0,'<table class="stepGrid">'+table.map((row,i)=>"<tr>"+row.map(cell=>i?"<td>"+cell+"</td>":"<th>"+cell+"</th>").join("")+"</tr>").join("")+"</table>");
  return parts.join("");
}

const items=bank,by=new Map(items.map(q=>[q.id,q]))
const kinds={single:'单选',judge:'判断',fill:'填空',short:'简答',asm:'汇编'},chapters=['全部章节','概论与信息表示','ARM 微处理器','ARM 指令系统','汇编程序设计','存储器','总线技术','中断与异常','I/O 接口']
const lessons=[0,0,1,2,5,6,6,7,8]
const st=state.studioV1??={log:{},fav:{},draft:{},round:null}
const f=st.filter??={type:'all',ch:0,scope:'all',n:3,random:true,word:''}
const rnd=a=>{a=a.slice();for(let i=a.length-1;i>0;i--){let j=Math.floor(Math.random()*(i+1));[a[j],a[i]]=[a[i],a[j]]}return a}
const text=s=>s.replace(/<\/?(strong|code|sup|sub)>/gi,'').replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&')
const tidy=s=>String(s??'').normalize('NFKC').trim().toUpperCase().replace(/[−–]/g,'-').replace(/\s+/g,' ')
const live=()=>st.round&&st.round.ids.every(id=>by.has(id))&&st.round.ids[st.round.i]
if(st.round&&!live())st.round=null
const modes={all:'全部',fresh:'未做',done:'已练',wrong:'待重练',due:'到期',fav:'收藏',trap:'易错专项'}
const fit=(q,s)=>s==='all'||s==='fresh'&&!st.log[q.id]||s==='done'&&!!st.log[q.id]||s==='wrong'&&st.log[q.id]?.redo||s==='due'&&st.log[q.id]?.due<=Date.now()||s==='fav'&&st.fav[q.id]||s==='trap'&&q.tag==='trap'
const pool=()=>items.filter(q=>(f.type==='all'||q.type===f.type)&&(!+f.ch||q.ch===+f.ch)&&fit(q,f.scope)&&tidy(q.id+' '+(q.title||'')+' '+text(q.stem)).includes(tidy(f.word)))
const count=s=>items.filter(q=>fit(q,s)).length
const key=()=>st.round.ids[st.round.i],cur=()=>by.get(key()),work=()=>st.draft[key()]??={v:[],help:false}
const codeHex=n=>'0x'+(n>>>0).toString(16).toUpperCase().padStart(8,'0')
function draw(view,body){
 fs.view=view;save()
 mount('<div class="studio">'+body+'</div>',view)
}
function filter(type='all',ch=0,scope='all'){
 Object.assign(f,{type,ch,scope,word:''});home()
}
// Only count time spent on the unfinished question in a visible tab.
let active=null,started=0
function pauseClock(){
 if(!active)return false
 active.elapsed=(active.elapsed||0)+Math.max(0,Date.now()-started)
 active=null
 return true
}
function track(x){
 if(active===x||document.hidden)return
 pauseClock();active=x;started=Date.now()
}
function leave(){if(!stale&&pauseClock())save()}
window.addEventListener('pagehide',leave)
document.addEventListener('visibilitychange',()=>{
 if(document.hidden)leave()
 else if(!stale&&fs.view==='round'&&live()&&!st.round.results[st.round.i])track(work())
})
function home(){
 pauseClock()
 let done=items.length-count('fresh'),wrong=count('wrong'),due=count('due')
 draw('studio',`${welcome(done,wrong,due)}
 ${live()?`<button id="resumeRound" class="continue" onclick="Studio.resume()">继续${kinds[cur().type]}　${key()}　·　第 ${st.round.i+1} / ${st.round.ids.length} 题</button>`:''}
 <div id="other"></div>
 <div class="kindTabs">${Object.entries({...kinds,all:'混合'}).map(([v,k])=>{
 let qs=items.filter(q=>v==='all'||v===q.type)
 return `<button data-type="${v}" aria-pressed="${f.type===v}" onclick="Studio.set('type','${v}')">${k}<small>${qs.filter(q=>st.log[q.id]).length} / ${qs.length}</small></button>`}).join('')}</div>
 <section class="work"><div class="bankFilters">
 <label>章节<select id="bChapter" onchange="Studio.set('ch',+this.value)">${chapters.map((c,i)=>`<option value="${i}" ${i===+f.ch?'selected':''}>${i?i+'　':''}${c}</option>`).join('')}</select></label>
 <label>范围<select id="bScope" onchange="Studio.set('scope',this.value)">${Object.entries(modes).map(([k,v])=>`<option value="${k}" ${k===f.scope?'selected':''}>${v}</option>`).join('')}</select></label>
 <label>每轮题量<select id="bNum" onchange="Studio.set('n',+this.value)">${[1,3,5,10,30].map(i=>`<option value="${i}" ${+f.n===i?'selected':''}>${i} 题</option>`).join('')}</select></label></div>
 <div class="row"><input id="bSearch" aria-label="搜题" placeholder="搜题号、题干或知识点" maxlength="72" value="${esc(f.word)}" oninput="Studio.search(this.value)"><label class="checkLine"><input id="bRandom" type="checkbox" ${f.random?'checked':''} onchange="Studio.set('random',this.checked)"> 随机题序</label></div>
 <div class="top"><button id="bStart" class="go" onclick="Studio.start()"></button><span id="bCount" class="fine"></span></div>
 <div id="bList"></div></section><div class="top fine"><span>混合随机尽量兼顾各题型。单选打乱选项，简答逐点自评，汇编可试跑。</span><button class="plain" onclick="Studio.info()">题目来源与复习规则</button></div>`)
 updateList()
}
function updateList(){
 const arr=pool()
 $('#bCount').textContent='符合条件 '+arr.length+' 题'
 $('#bStart').disabled=!arr.length
 $('#bStart').textContent=arr.length?'开始练习 · '+Math.min(f.n,arr.length)+' 题':'暂无匹配题'
 $('#bList').innerHTML=arr.length?`<details ${f.word||f.scope!=='all'?'open':''}><summary>选一道开始</summary><div class="indexBank">${arr.map(q=>`<button onclick="Studio.start('${q.id}')"><small>${q.id} · ${kinds[q.type]}</small><span>${esc(q.title||text(q.stem))}</span><em>${st.fav[q.id]?'★ ':''}${st.draft[q.id]?'草稿':st.log[q.id]?.redo?'待重练':st.log[q.id]?'已练':''}</em></button>`).join('')}</div></details>`:'<p class="fine">可切到混合题型或清除筛选。</p><button onclick="Studio.filter()">清除筛选</button>'
}
function set(k,v){
 f[k]=v
 if(k==='type')for(const b of document.querySelectorAll('.kindTabs button'))b.setAttribute('aria-pressed',String(b.dataset.type===v))
 if(k==='scope'){
  $('#errors').classList.toggle('active',v==='wrong')
  $('#practice').classList.toggle('active',v!=='wrong')
 }
 save()
 if(k==='n'){
  const count=pool().length
  $('#bStart').textContent=count?'开始练习 · '+Math.min(f.n,count)+' 题':'暂无匹配题'
 }else if(k!=='random')updateList()
}
function search(v){
 f.word=v
 if(by.has(tidy(v))&&!pool().length){
   let q=by.get(tidy(v));Object.assign(f,{type:q.type,scope:'all',ch:0})
   refreshView(home);$('#bSearch').focus({preventScroll:true});return
 }
 save();updateList()
}
function launch(ids){st.round={run:crypto.randomUUID(),ids,i:0,results:[],orders:{}};resume()}
function shuffled(ids){
 if(f.type!=='all')return rnd(ids)
 let bins=Object.keys(kinds).map(t=>rnd(ids.filter(id=>by.get(id).type===t))),out=[]
 while(out.length<ids.length)for(const b of rnd(bins))if(b.length)out.push(b.pop())
 return out
}
function start(id){
 let a=pool()
 if(!a.length)return
 if(live()&&!confirm('开始新一轮会替换当前题序。草稿、收藏和已提交的记录都会保留，继续吗？'))return
 if(id&&a.some(q=>q.id===id))launch([id])
 else {let ids=a.map(q=>q.id);launch((f.random?shuffled(ids):ids).slice(0,f.n))}
}
function info(){
 modal('练习范围与来源',`<p>日常练习不载入上年卷的单选、引用该卷的章节题和另行筛出的相似题。原卷与订正只保留在电脑本地。相同课程的基础概念仍会出现。</p><p>${items.filter(q=>q.options).length} 道单选和判断选自 <a target="_blank" rel="noopener" href="https://github.com/buaakevin1024/microcomputer-principles-quiz/tree/2922e0620b3cbd56b15b88ddcae3cd075b36483e">BUAA_Kevin 的微机题库</a>，保留原编号，按本学期课件和教材复核并修订题干、选项及解析，图表及显示代码据其 MIT 许可版本改编。仅供个人学习交流。其余为自编练习。</p><p>独立通过后按 1、2、4、7 天复习。做错、看提示或先看解答，在「待重练」里保留，10 分钟后也会进「到期」。简答由你逐点自评，汇编每题检查 8 个样例。通过样例后仍应核对题意和边界条件。同步版单独记录进度。</p><p>可按题号找回草稿。暂停可续练，新一轮会替换上一次的题序。</p>`)
}
function tools(){
 modal('汇编练习说明',`<p>写一个以 BX LR 结束的子程序，用 R0–R3。标号可独占一行或带冒号，分号后可以加注释。支持十进制、0x 十六进制立即数。</p><pre>MOV MVN ADD SUB RSB MUL
AND ORR EOR BIC LSL LSR ASR
CMP CMN TST SXTB SXTH UXTB UXTH
LDR LDRB LDRH LDRSB LDRSH
B BEQ BNE BLT BGE BGT BLE
BLO BHS BHI BLS BCC BCS BMI BPL
BVS BVC BX LR</pre><p>支持常用 S 后缀、简单偏移和后索引。数据区只读，从 0x20000000 开始，小端。每次最多执行 3000 步。试跑展示首个未过样例或首个用例的前 36 步。</p><p>这是课程指令子集的逻辑模拟，不检查机器码编码、所有标志细节或真实硬件时序。其他合法写法可展开参考，按要点自评。</p>`)
}

function evidence(q){return '<details class="verified"><summary>核对课件和教材</summary><p>'+esc(q.audit.ref)+'</p><small>按课件 PDF 页和教材标注页码查阅本地原文。</small></details>'}
function ref(q){
 if(q.options)return solutionHTML({...q,explanation:q.explain})
 return `<p class="ans">${esc(q.explain)}</p>${q.code?'<pre>'+esc(q.code)+'</pre>':''}`
}
function fieldOK(v,field){
 const val=tidy(v)
 if(!val)return false
 return field.accept.some(a=>{
 let ans=tidy(a).replaceAll(' ','')
 if(ans===val)return true
 if(field.accept.some(v=>/^0x/i.test(v))){
 const h=val.replaceAll(' ','')
 return /^(?:0X[A-F0-9]{1,8}|[A-F0-9]{1,8}H?)$/.test(h)&&parseInt(h,16)===parseInt(ans,16)
 }
 if(field.accept.some(v=>/^0b/i.test(v)))return false
 const number=/^[+-]?\d+(?:\.\d+)?$/
 const canon=s=>s.replace(/^\+/,'').replace(/^(-?)0+(?=\d)/,'$1').replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'').replace(/^-0$/,'0')
 return number.test(ans)&&number.test(val)&&canon(val)===canon(ans)
 })
}
function testInfo(t){
 return `<span class="sampleIn">${t.regs.map((n,i)=>'R'+i+'='+codeHex(n)).join('　')}${t.mem?.length?'<br>内存 [0x20000000]　'+t.mem.map(n=>hex(n)).join(' '):''}</span>`
}
function report(q,src){
 let v=runCode(src,q)
 if(v.error)return '<p class="bad">'+esc(v.error)+'</p>'
 let idx=v.rows.findIndex((x,i)=>x.out!==(q.tests[i].out>>>0))
 let steps=v.rows[Math.max(idx,0)].trace||[]
 return `<p class="${v.pass?'good':'bad'}">样例通过 ${v.rows.filter((x,i)=>x.out===(q.tests[i].out>>>0)).length} / ${q.tests.length}${v.pass?'　·　也请核对题目要求和边界条件':''}</p>`+v.rows.map((x,i)=>{
 let t=q.tests[i],ok=x.out===(t.out>>>0)
 return `<details class="sample" ${i===idx?'open':''}><summary>${ok?'✓':'×'} 用例 ${i+1}　${x.error?'执行中止':codeHex(x.out)}</summary>${testInfo(t)}<p>期望 R0 = ${codeHex(t.out)}${x.error?'　'+esc(x.error):'　·　执行 '+x.steps+' 步'}</p></details>`
 }).join('')+(steps.length?`<details><summary>用例 ${Math.max(idx,0)+1} · 指令执行前的寄存器</summary><div class="trace">行号    R0        R1        R2        R3\n${steps.map(([ln,...r])=>String(ln).padStart(3)+'   '+r.map(n=>hex(n,8)).join('  ')).join('\n')}</div></details>`:'')
}
function resume(turn=0){
 if(!live())return home()
 let a=st.round,q=cur(),r=a.results[a.i],x=r?(r.v?r:{...r,v:[],omitted:true}):work(),open=x.open||r,order=a.orders[q.id]??=(q.type==='single'?rnd([0,1,2,3]):q.options?[0,1]:[])
 if(!r)track(x)
 const multi=a.ids.length>1,remaining=a.ids.filter((_,i)=>!a.results[i]).length
 let type=q.type,asm=type==='asm',essay=type==='short'||asm
 let html=`<div class="top fine"><button class="plain" onclick="Studio.home()">暂停并保存</button><button class="roundMap" aria-haspopup="dialog" onclick="Studio.sheet()"><span class="mapIcon" aria-hidden="true"></span>答题卡 <span aria-live="polite" aria-atomic="true">${a.i+1}/${a.ids.length}</span></button><button id="bFav" aria-pressed="${!!st.fav[q.id]}" onclick="Studio.fav()">${st.fav[q.id]?'★ 已收藏':'☆ 收藏'}</button></div>
 <div class="slots">${a.ids.map((_,i)=>`<i class="${i===a.i?'now':a.results[i]?'done':''}"></i>`).join('')}</div>
 ${multi?`<div class="deckNav">
 <button class="plain" id="cardPrev" onclick="Studio.move(-1)" ${a.i===0?'disabled':''}>‹ 上一题</button>
 <span class="fine"><span class="touchCue">左右滑动切题</span><span class="mouseCue">已答 ${a.ids.length-remaining} / ${a.ids.length}</span></span>
 <button class="plain" id="cardNext" onclick="Studio.move(1)" ${a.i===a.ids.length-1?'disabled':''}>下一题 ›</button></div>`:''}
 <section class="work" id="questionCard"><div class="eyebrow"><i></i>${q.id} · ${kinds[type]} · 第 ${q.ch} 章 ${chapters[q.ch]}</div>
 <h2 class="question">${q.options?rich(q.stem):esc(q.title)}</h2>
 ${q.options?signalPlot(q.id):'<p class="ans">'+esc(q.stem)+'</p>'}`
 if(q.options)html+=order.map((n,i)=>`<button class="opt ${open&&q.answer===n?'yes':open&&x.pick===n?'no':''}" ${open?'disabled':''} onclick="Studio.choose(${n})"><b>${type==='judge'?(i?'×':'✓'):'ABCD'[i]}</b><span>${rich(q.options[n])}</span>${open&&q.answer===n?'✓':x.pick===n?'×':''}</button>`).join('')
 if(x.omitted)html+='<p class="memo">这道题已提交。原作答可在学情记录中查看。</p>'
 if(type==='fill'&&!x.omitted)html+='<div class="blanks">'+q.fields.map((field,i)=>`<label>${esc(field.label)}<input class="field" autocorrect="off" autocapitalize="off" maxlength="96" id="blank${i}" autocomplete="off" value="${esc(x.v[i])}" ${open?'readonly':''} oninput="Studio.input(${i},this.value)" onkeydown="if(event.key==='Enter'&&!event.isComposing)Studio.enter(${i})">${open?`<small class="${fieldOK(x.v[i],field)?'good':'bad'}">${fieldOK(x.v[i],field)?'✓ 正确':'参考　'+esc(field.accept[0])}</small>`:''}</label>`).join('')+'</div>'
 if(essay&&!x.omitted){
 if(!open&&st.log[q.id]?.answer?.[0]&&!x.ran)html+=x.viewOld?'<details open><summary>上次提交的草稿</summary><pre>'+esc(st.log[q.id].answer[0])+'</pre></details>':'<button class="plain" onclick="Studio.previous()">看上次提交的草稿（计作提示）</button>'
 if(asm)html+=`<details><summary>输入样例与预期结果</summary>${testInfo(q.tests[0])}<p>期望 R0 = ${codeHex(q.tests[0].out)}</p></details>`
 html+=`<textarea id="bText" autocorrect="off" autocapitalize="off" maxlength="${asm?6000:4000}" spellcheck="false" aria-label="我的${kinds[type]}作答" rows="${asm?10:6}" ${open?'readonly':''} placeholder="${asm?'在这里写汇编，结尾用 BX LR':'先合上笔记，用自己的话写出要点。'}" oninput="Studio.input(0,this.value)">${esc(x.v[0])}</textarea>`
 if(asm)html+=`<div class="top"><button class="plain" onclick="Studio.tools()">支持的指令与限制</button><small>逻辑模拟 · 非完整汇编器</small></div><div id="testLog" aria-live="polite">${x.ran?report(q,x.v[0]):''}</div>`
 }
 html+='<div id="notice" role="status" class="bad"></div>'
 if(!open){
 if(x.help)html+=`<p class="memo">${esc(q.hint||'已翻阅资料，本题稍后再独立做一遍。')}</p>`
 html+=`<div class="row controls">
 ${asm?'<button class="go" id="bRun" onclick="Studio.run()">试跑代码</button><button id="bCommit" onclick="Studio.submit()">提交检测</button>':type==='fill'?'<button id="bCommit" class="go" onclick="Studio.submit()">提交核对</button>':type==='short'?'<button id="bCommit" class="go" onclick="Studio.submit()">对照要点自评</button>':''}
 ${q.hint&&!x.help?'<button class="plain" onclick="Studio.hint()">提示</button>':''}
 <button class="plain" id="bSee" onclick="Studio.reveal()">${asm?'参考解与自评':'先看解析'}</button></div>`
 }else{
 if(r)html+=`<div class="verdict ${r.solo?'yes':'no'}" aria-live="polite">${r.solo?(asm?'已通过全部样例':type==='short'?'自评通过':'独立答对'):r.ok?'有帮助下完成，稍后再试':r.skip?'已看解析，稍后重练':'已加入待重练'}${q.options?'　·　'+(type==='single'?'正确选项 '+'ABCD'[order.indexOf(q.answer)]:q.options[q.answer]):''}</div>`
 if(essay&&!r)html+=`<h3>对照自己的答案，勾出已经写到的要点</h3>${q.points.map((v,i)=>`<label class="rubric"><input type="checkbox" ${x.ticks?.[i]?'checked':''} onchange="Studio.tick(${i},this.checked)">${esc(v)}</label>`).join('')}`
 html+=`<div class="solution"><h3>${essay?'参考解法':'解析'}</h3>${ref(q)}${evidence(q)}</div>`
 if(!r)html+=`<div class="row"><button class="go" id="bSelf" onclick="Studio.self()">记录自评</button><button onclick="Studio.self(true)">还要重练</button></div><small>全部勾选才计通过，提前看提示或参考解会保留在待重练。</small>`
 else html+=`<div class="endActions"><button class="go" id="bNext" onclick="Studio.next()">${!remaining?'看本轮记录':a.i+1<a.ids.length&&!a.results[a.i+1]?'下一题':'继续未答题'} ${ic('go')}</button>${multi?'<button class="plain" aria-haspopup="dialog" onclick="Studio.sheet()">答题卡</button>':''}</div>`
 }
 html+=`</section><div class="top fine"><button class="plain" onclick="Studio.reading()">${ic('book')} 查阅出处</button><span>${q.options?'同学题库（校订） · '+q.id:'自习室原创'}　${!open?'提交前查阅会安排重练':''}</span></div>`
 draw('round',html)
 if(turn)animateCard(turn)
 else if(open)present($('.verdict,.rubric'))
}
function present(el){
 if(!el)return
 const view=$('#roomScroll'),r=el.getBoundingClientRect()
 if(r.top<0||r.top>view.clientHeight*.55||r.bottom>view.clientHeight)el.scrollIntoView({block:'start'})
}
function input(i,v){
 const x=work();while(x.v.length<=i)x.v.push('');x.v[i]=v;x.ran=false;save()
 if($('#testLog'))$('#testLog').innerHTML=''
 $('#notice').textContent=''
}
function enter(i){let n=$('#blank'+(i+1));if(n)n.focus();else if($('#bCommit'))submit()}
function fav(){st.fav[key()]=!st.fav[key()];enqueue('favorite',{qid:key(),value:st.fav[key()]});save();$('#bFav').textContent=st.fav[key()]?'★ 已收藏':'☆ 收藏';$('#bFav').setAttribute('aria-pressed',String(st.fav[key()]))}
function previous(){work().viewOld=true;hint()}
function hint(){work().help=true;resume();present($('.memo'))}
function reading(){help();modal('复习出处','<p>'+esc(cur().audit.ref)+'</p><p>请用电脑上的原版自习室查看原文。已使用提示的题会安排重练。</p>')}
function help(){if(fs.view==='round'&&live()&&!st.round.results[st.round.i]&&!work().open){work().help=true;save()}}
function warn(text){$('#notice').textContent=text;present($('#notice'))}
function run(){
 let x=work();if(!x.v[0]?.trim())return warn('先写一段代码。')
 x.ran=true;save();$('#testLog').innerHTML=report(cur(),x.v[0]);present($('#testLog'))
}
function logTry(q,x,ok,solo){
 pauseClock()
 const v=q.code&&x.v[0]?runCode(x.v[0],q):null
 const passed=v?.rows?.filter((a,i)=>!a.error&&a.out===(q.tests[i].out>>>0)).length??(q.code?0:null)
 enqueue('attempt',{qid:q.id,choice:x.pick??null,answer:Array.from(x.v,t=>t??''),ticks:(x.ticks||[]).map(Boolean),ok:!!ok,solo:!!solo,help:!!x.help,skip:!!x.skip,seconds:Math.round((x.elapsed||0)/1000),mode:x.skip?'reveal':q.code?'code':q.points?'self':'auto',passed})
}
function commit(ok){
 let a=st.round,q=cur();if(a.results[a.i])return
 const x=work(),solo=!!(ok&&!x.help&&!x.skip)
 logTry(q,x,ok,solo)
 a.results[a.i]={...x,solo,ok};delete st.draft[q.id];resume()
}
function choose(n){work().pick=n;commit(n===cur().answer)}
function reveal(){
 let q=cur(),x=work();x.skip=true;x.help=true
 if(q.points&&x.v[0]?.trim()){x.open=true;resume()}else commit(false)
}
function submit(){
 let q=cur(),x=work()
 if(q.fields){
 let j=q.fields.findIndex((_,i)=>!x.v[i]?.trim())
 if(j>=0){$('#notice').textContent='还有空没填。';$('#blank'+j).focus();return}
 return commit(q.fields.every((b,i)=>fieldOK(x.v[i],b)))
 }
 if(!x.v[0]?.trim()){$('#bText').focus();warn('先写下你的回答，或选择查看参考解。');return}
 if(q.type==='asm'){
   let v=runCode(x.v[0],q)
   if(!v.pass){logTry(q,x,false,false);x.elapsed=0;track(x);x.help=true;run();warn('尚未通过。可以继续修改，或点参考解与自评。');return}
   x.ran=true;return commit(true)
 }
 x.open=true;resume()
}
function tick(i,v){(work().ticks??=[false,false,false])[i]=v;save()}
function self(redo=false){commit(!redo&&cur().points.every((_,i)=>work().ticks?.[i]))}
function sheet(){
 if(stale||dock.open||fs.view!=='round'||!live())return
 const a=st.round,done=a.ids.filter((_,i)=>a.results[i]).length
 const skipped=a.results.filter(r=>r?.skip).length
 const cells=a.ids.map((id,i)=>{
  const answered=!!a.results[i],current=i===a.i
  const label=`第 ${i+1} 题，${kinds[by.get(id).type]}，${answered?'已答':'未答'}${current?'，当前题':''}`
  return `<button type="button" data-index="${i}" aria-label="${label}" class="sheetCell${answered?' answered':''}"${current?' aria-current="step"':''}>${i+1}</button>`
 }).join('')
 modal('本轮答题卡',`<div class="sheetSummary">
  <span><i class="answered"></i>已答 <b>${done}</b></span>
  <span><i></i>未答 <b>${a.ids.length-done}</b></span>
  <span><i class="current"></i>当前 <b>${a.i+1}</b></span>
 </div><div class="sheetGrid">${cells}</div>
 <p class="sheetHint">点题号跳转，未提交的草稿算未答。${skipped?'本轮有 '+skipped+' 题先看了解析，已计入已答。':''}</p>`)
 const grid=$('.sheetGrid')
 grid.onclick=e=>{
  const cell=e.target.closest('.sheetCell')
  if(!cell||stale||a!==st.round)return
  dock.close()
  move(Number(cell.dataset.index)-a.i)
 }
 const activeCell=grid.querySelector('[aria-current]')
 activeCell.focus({preventScroll:true})
 activeCell.scrollIntoView({block:'nearest'})
}
function move(delta){
 const a=st.round
 if(stale||dock.open||fs.view!=='round'||!live()||!delta)return
 const target=a.i+delta
 if(target<0||target>=a.ids.length)return
 pauseClock()
 a.i=target
 resume(Math.sign(delta))
}
const reduced=()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches
function animateCard(direction){
 const card=$('#questionCard')
 if(!reduced()&&card?.animate)card.animate([
  {transform:'translateX('+direction*72+'%)',opacity:.55},
  {transform:'none',opacity:1}
 ],{duration:210,easing:'cubic-bezier(.18,.76,.3,1)'})
}
// Claim a gesture only after its direction is clear. Native scrolling and text selection take priority.
const surface=$('#focus')
let drag=null
function release(){
 if(!drag)return
 const {card,dx}=drag
 drag=null
 card.style.transform=''
 if(dx&&!reduced()&&card.animate)card.animate([{transform:'translateX('+dx+'px)'},{transform:'none'}],{duration:145,easing:'ease-out'})
}
surface.addEventListener('touchstart',e=>{
 release()
 const card=$('#questionCard'),t=e.touches[0]
 if(stale||dock.open||!card||!$('.deckNav')||e.touches.length!==1||!window.getSelection()?.isCollapsed)return
 if(e.target.closest('textarea,input,select,label,pre,.trace,code[contenteditable],a,summary,[contenteditable=true]'))return
 if(t.clientX<20||t.clientX>innerWidth-20)return
 drag={card,x:t.clientX,y:t.clientY,dx:0,start:performance.now(),locked:false}
},{passive:true})
surface.addEventListener('touchmove',e=>{
 if(!drag)return
 if(e.touches.length!==1||!drag.card.isConnected||!e.cancelable)return release()
 const t=e.touches[0],x=t.clientX-drag.x,y=t.clientY-drag.y
 if(!drag.locked){
  if(Math.max(Math.abs(x),Math.abs(y))<10)return
  if(Math.abs(x)<Math.abs(y)*1.5||!window.getSelection()?.isCollapsed)return release()
  drag.locked=true
 }
 e.preventDefault()
 const a=st.round,edge=x>0?a.i===0:a.i===a.ids.length-1
 drag.dx=x*(edge ? .13 : .78)
 if(!reduced())drag.card.style.transform='translateX('+drag.dx+'px)'
},{passive:false})
surface.addEventListener('touchcancel',release,{passive:true})
surface.addEventListener('touchend',e=>{
 if(!drag?.locked||!drag.card.isConnected||stale||dock.open||e.touches.length)return release()
 if(e.cancelable)e.preventDefault()
 const t=e.changedTouches[0],x=t.clientX-drag.x,y=t.clientY-drag.y
 const limit=Math.min(86,Math.max(46,drag.card.clientWidth*.19))
 const fast=performance.now()-drag.start<270&&Math.abs(x)>=38
 if(Math.abs(x)<1.35*Math.abs(y)||(!fast&&Math.abs(x)<limit))return release()
 const delta=x<0?1:-1,target=st.round.i+delta
 if(target<0||target>=st.round.ids.length)return release()
 drag=null
 move(delta)
},{passive:false})
function next(){
 const a=st.round
 if(!a.results[a.i])return
 for(let step=1;step<a.ids.length;step++){
  const target=(a.i+step)%a.ids.length
  if(!a.results[target])return move(target-a.i)
 }
 const retry=a.ids.filter((id,i)=>!a.results[i].solo)
 st.lastIds=a.ids.slice();st.round=null;st.lastRetry=retry
 draw('studio',`<div class="eyebrow"><i></i>本轮记录</div><h1>独立通过 ${a.ids.length-retry.length} / ${a.ids.length}</h1><section class="work">${a.ids.map((id,i)=>`<div class="recap"><b>${id}</b><span>${esc(by.get(id).title||text(by.get(id).stem))}</span><small>${a.results[i].solo?'通过':'待重练'}</small></div>`).join('')}<div class="row">${retry.length?'<button id="bRetry" class="go" onclick="Studio.retry()">重练这几题</button>':'<button id="bMore" class="go" onclick="Studio.more()">再练一轮</button>'}<button onclick="Studio.home()">返回题库</button></div></section>`)
}
function retry(){if(st.lastRetry?.length)launch(st.lastRetry)}
function more(){
 let a=pool().map(q=>q.id),last=st.lastIds||[]
 if(!a.length)return home()
 if(f.random)a=shuffled(a.filter(id=>!last.includes(id))).concat(shuffled(a.filter(id=>last.includes(id))))
 else{let i=a.indexOf(last.at(-1));if(i>=0&&i<a.length-1)a=a.slice(i+1)}
 launch(a.slice(0,f.n))
}
return {sheet,move,leave,previous,home,filter,set,search,start,resume,info,tools,input,enter,fav,hint,reading,help,run,choose,reveal,submit,tick,self,next,retry,more}
})()
