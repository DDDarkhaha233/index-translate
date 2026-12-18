import {defaults,supported,langs,srt} from './common.mjs'
import {variantKey,videoId} from './cache.mjs'
import {readSrt} from './srt.mjs'
import {setupTransfer} from './transfer.mjs'
import {setupQueue} from './queue-panel.mjs'
const $=id=>document.getElementById(id)
const send=(op,fields={})=>chrome.runtime.sendMessage({to:'worker',op,...fields})
const [tab]=await chrome.tabs.query({active:true,currentWindow:true})
const valid=supported(tab?.url)
const video=videoId(tab?.url)
const history=all=>chrome.tabs.sendMessage(tab.id,{op:'history',all},{frameId:0}).catch(()=>null)
const cfg=await chrome.storage.local.get(defaults)
for(const [value,name] of Object.entries(langs)) $('target').add(new Option(name,value))
const modes=document.querySelectorAll('[data-mode]')
let active=false,lock=false,last,error=''
let batchRunning=false
let background=false,hasJob=false
let usingSrt=false,preferOnline=false
let stats={},confirming=null,clearTimer
function cacheControls(){
  $('cache').disabled=active || tab.incognito
  $('cache').checked=cfg.cache && !tab.incognito
  $('forget').disabled=active || !stats.here
  $('clearAll').disabled=active || background || tab.incognito || (!stats.total && !hasJob)
  $('removeSrt').hidden=!stats.imported
  $('removeSrt').disabled=active
  $('removeSrt').textContent=confirming==='srt'?'确认移除？':'移除 SRT'
  $('forget').textContent=confirming==='video'?'确认清除此分集？':'清除此分集'
  $('clearAll').textContent=confirming==='all'?'确认清空全部？':'清空全部'
  $('cacheStats').textContent=tab.incognito ? '无痕浏览不保存字幕' : stats.error ? '缓存读取失败' :
    '此分集 '+(stats.here||0)+' 项 · 本机共 '+(stats.total||0)+' 项（含静音段及 SRT）'
  $('cacheTip').textContent=active ? '停止后可以管理缓存。' : confirming==='srt'?'仅移除此分集导入的 SRT，保留听译缓存。':
    background?'已启动的分集任务会继续缓存。清空全部前请先停止后台任务。':'清理分集或全部缓存会一并移除导入的字幕。'
}
async function readStats(){
  stats=await send('cacheInfo',{tabId:tab.id,cfg})
  cacheControls()
}
function cancelConfirm(){
  confirming=null
  clearTimeout(clearTimer)
  cacheControls()
}
async function clearCache(which){
  if(active) return
  if(confirming!==which){
    confirming=which
    clearTimeout(clearTimer)
    clearTimer=setTimeout(cancelConfirm,4500)
    cacheControls()
    return
  }
  cancelConfirm()
  const result=await send('cacheClear',{tabId:tab.id,which,video})
  if(result.error) error=result.error
  else {stats=result;error=''}
  await refresh()
}
$('library').ontoggle=()=>{cancelConfirm();if($('library').open) readStats()}
$('cache').onchange=async()=>{cfg.cache=$('cache').checked;error='';change();await readStats();refresh()}
$('removeSrt').onclick=()=>clearCache('srt')
$('forget').onclick=()=>clearCache('video')
$('clearAll').onclick=()=>clearCache('all')
function paint(){
  for(const key of ['src','target','model','size','bottom','timing']) $(key).value=cfg[key]
  $('explain').textContent={
    sync:'开始和跳转时最多等 10 秒，点播放可跳过等待。',
    continuous:'视频不停播，准备好后按时间显示，跳过已过期的字幕。',
    live:'识别正在播放的声音，字幕会落后几秒。'
  }[cfg.timing]
  for(const button of modes) button.setAttribute('aria-pressed',button.dataset.mode===cfg.mode)
  $('px').textContent=cfg.size+' px'
  $('percent').textContent=cfg.bottom+'%'
  const zh=cfg.target==='zh'
  const rows=last?.rows || (usingSrt?[]:[{source:zh?'Welcome to our science class.':'欢迎来到科学课堂。',target:{
    zh:'欢迎来到科学课堂。',en:'Welcome to our science class.',ja:'科学の授業へようこそ。',ko:'과학 수업에 오신 것을 환영합니다.',es:'Bienvenidos a la clase de ciencias.',ar:'مرحبًا بكم في درس العلوم.',pt:'Bem-vindos à aula de ciências.'
  }[cfg.target]}])
  const source=rows.map(r=>r.source).join(' ')
  const target=rows.map(r=>r.target).join(' ')
  $('translation').textContent=cfg.mode==='source'||!target ? source:target
  $('original').textContent=cfg.mode==='both' && target && source!==target ? source:''
  $('engine').textContent=usingSrt?'已绑定本集 · 本地 SRT':last?.engine || '字幕预览'
}
async function refresh(){
  if(lock || $('home').hidden) return
  const [s,raw,bg]=await Promise.all([send('state'),valid ? history(false) : null,send('queueState')])
  const wasRunning=background
  hasJob=!!bg.whole
  background=['running','waiting'].includes(bg.whole?.stage)
  $('queue').textContent=background ? (bg.whole.stage==='waiting'?'后台等待':'后台 '+bg.whole.percent+'%'):'分集翻译'
  $('queue').title=background ? bg.series+' · 分集翻译进度与停止控制':'选择多个分集，逐集翻译并缓存'
  if(lock) return
  if((active && !s.doc) || (wasRunning && !background)) await readStats()
  if(lock) return
  active=!!s.doc
  const other=active && tab.id!==s.tabId
  const here=valid && !tab.incognito && video && stats.video===video && cfg.cache
  const hasSrt=!!(here && stats.imported)
  if(active && !other) preferOnline=!s.imported
  usingSrt=hasSrt && !preferOnline && !other
  const h=!usingSrt && raw?.variant===variantKey(cfg)?raw:null
  const batch=s.whole || (!active && cfg.cache ? h?.whole : null)
  batchRunning=!!s.whole
  document.body.classList.toggle('srtView',usingSrt)
  $('origins').hidden=!hasSrt || other
  $('localMode').setAttribute('aria-pressed',usingSrt)
  $('onlineMode').setAttribute('aria-pressed',!usingSrt)
  $('localMode').disabled=$('onlineMode').disabled=active
  $('srtInfo').hidden=!usingSrt
  $('srtInfo').textContent=active?'字幕已保存，随视频同步显示。停止后可切换来源。':'字幕已保存在本机，点击「显示本地字幕」即可使用。'
  $('localNote').hidden=!usingSrt
  $('dataNote').hidden=usingSrt
  $('import').disabled=active
  $('import').textContent=stats.imported?'↑ 替换 SRT':'↑ 导入 SRT'
  $('import').title=active?'请先停止当前任务':stats.imported?'替换本集已导入的字幕，保留在线听译缓存':'导入本地字幕并绑定当前分集'
  $('whole').hidden=batchRunning || other || usingSrt
  $('whole').disabled=!here
  $('whole').textContent=!batch?'一键翻译整片':batch.stage==='complete'?'已缓存整片':'继续翻译整片'
  if(batch?.stage==='complete') $('whole').disabled=true
  $('batch').hidden=!batch
  if(batch){
    $('phase').textContent={running:'后台翻译中',complete:'整片已缓存',partial:'部分未完成',stopped:'翻译已停止'}[batch.stage]
    $('fraction').textContent=batch.done+' / '+batch.total+' 段 · '+batch.percent+'%'
    $('bar').value=batch.percent
    $('batchNote').textContent='复用 '+batch.restored+' 段 · 新存 '+(batch.done-batch.restored)+' 段'+
      (batch.echoOnly?' · Echo 初译 '+batch.echoOnly+' 段':'')+(batch.failed?' · 失败 '+batch.failed+' 段':'')
  }
  document.body.classList.toggle('live',active)
  $('toggle').textContent=batchRunning?'停止整片翻译并保留进度':other?'停止另一页的听译':
    usingSrt?(active?'停止显示':'显示本地字幕'):active?'停止听译':'开始听译'
  $('toggle').disabled=!active && !valid
  $('status').textContent=active?(s.sync?s.progress:'采集 · '+(s.busy?'处理中':s.progress)):'未开启'
  $('hint').textContent=error || s.warning || batch?.warning || (other?'任务正在另一个标签页运行。':!valid?'请先打开 B 站视频、番剧或直播播放页。':
    tab.incognito?'无痕窗口不能缓存整片或导入字幕。':!stats.video?'整片翻译和导入字幕需要可识别分集的点播视频。':!cfg.cache?'开启本地字幕缓存后可翻译整片或导入字幕。':'')
  for(const key of ['src','target','model','timing','swap']) $(key).disabled=active || key==='swap' && !['zh','en'].includes(cfg.target)
  $('save').disabled=!usingSrt && !h?.count && (!stats.available || !cfg.cache)
  $('count').textContent=usingSrt?stats.imported+' 条':h?.count?h.count+' 段':''
  const local=h?.local
  $('localStatus').textContent=tab.incognito ? '无痕模式' : !cfg.cache?'已关闭':
    usingSrt?'SRT · '+stats.imported+' 条':active && !other && local ? (local.error?'缓存异常':!local.enabled?'本页不保存':
      '复用 '+local.restored+' 段 · 新存 '+local.written+' 段') :
    stats.here?'此分集 '+stats.here+' 项':'已开启'
  cacheControls()
  last=usingSrt && raw?.imported ? raw.last : h?.last
  paint()
  if(batch){
    $('engine').textContent=(other?'另一标签页 · ':'')+'整片翻译'
    $('count').textContent=other?'':(h?.count||0)+' 段有字幕'
  }
}
function change(){
  paint()
  chrome.storage.local.set(cfg)
  if(active) send('style',{style:{mode:cfg.mode,size:cfg.size,bottom:cfg.bottom}})
}
for(const key of ['src','target','model','size','bottom','timing']) $(key).oninput=()=>{
  cfg[key]=['size','bottom'].includes(key)?Number($(key).value):$(key).value
  if(cfg.src===cfg.target){
    if(key==='src') cfg.target=cfg.src==='zh'?'en':'zh'
    else cfg.src='auto'
  }
  if(!active) $('swap').disabled=!['zh','en'].includes(cfg.target)
  change()
  if(['src','target','model'].includes(key)) readStats().then(refresh)
}
$('swap').onclick=()=>{
  cfg.src=cfg.target
  cfg.target=cfg.src==='zh'?'en':'zh'
  change()
  readStats().then(refresh)
}
for(const b of modes) b.onclick=()=>{cfg.mode=b.dataset.mode;change()}
async function run(whole,file){
  cancelConfirm()
  lock=true
  error=''
  $('toggle').disabled=true
  $('whole').disabled=true
  $('import').disabled=true
  if(file) $('import').textContent='正在导入…'
  else if(whole) $('whole').textContent='正在读取音轨…'
  else $('toggle').textContent=active?'正在停止…':'正在连接…'
  try {
    const op=file?'srt':whole?'whole':active?'stop':usingSrt?'srt':'start'
    const result=await send(op,{tabId:op==='stop'?null:tab.id,cfg,video,text:file?await readSrt(file):undefined})
    error=result.error || ''
    if(!error && file) preferOnline=false
  } catch(e){error=e.message}
  finally {lock=false;await readStats();await refresh()}
}
$('toggle').onclick=()=>run(false)
$('whole').onclick=()=>run(true)
$('localMode').onclick=()=>{preferOnline=false;error='';refresh()}
$('onlineMode').onclick=()=>{preferOnline=true;error='';refresh()}
$('import').onclick=()=>{
  if(!video || video!==stats.video || tab.incognito || !cfg.cache){
    error=!cfg.cache?'请先在「本地字幕缓存」中勾选「自动保存并复用字幕」。':'请在普通窗口打开 B 站点播视频后重新打开面板。'
    refresh()
    return
  }
  $('srtFile').click()
}
$('srtFile').onchange=()=>{
  const [file]=$('srtFile').files
  $('srtFile').value=''
  if(file && !lock) run(false,file)
}
$('save').onclick=async()=>{
  let h=usingSrt?null:await history(true)
  if(!h?.rows?.length || h.variant!==variantKey(cfg)) h=await send('cacheExport',{tabId:tab.id,cfg,video,imported:usingSrt})
  if(!h?.rows?.length) {error='当前设置下没有可导出的字幕';return}
  const link=document.createElement('a')
  link.href=URL.createObjectURL(new Blob(['\ufeff',srt(h.rows,cfg.mode)],{type:'text/plain;charset=utf-8'}))
  link.download='听译-'+new Date().toISOString().slice(0,19).replaceAll(':','-')+'.srt'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),5000)
}
setupQueue({tab,video,cfg,send,onReturn:async()=>{
  error=''
  await readStats()
  await refresh()
}})
setupTransfer({tab,video,cfg,send,onReturn:async imported=>{
  if(imported) preferOnline=false
  error=''
  await readStats()
  await refresh()
}})
await readStats()
await refresh()
setInterval(refresh,900)
