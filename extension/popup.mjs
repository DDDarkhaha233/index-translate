import {defaults,supported,langs,srt} from './common.mjs'
import {variantKey} from './cache.mjs'
const $=id=>document.getElementById(id)
const send=(op,fields={})=>chrome.runtime.sendMessage({to:'worker',op,...fields})
const [tab]=await chrome.tabs.query({active:true,currentWindow:true})
const valid=supported(tab?.url)
const history=all=>chrome.tabs.sendMessage(tab.id,{op:'history',all},{frameId:0}).catch(()=>null)
const cfg=await chrome.storage.local.get(defaults)
for(const [value,name] of Object.entries(langs)) $('target').add(new Option(name,value))
const modes=document.querySelectorAll('[data-mode]')
let active=false,lock=false,last,error=''
let batchRunning=false
let stats={},confirming=null,clearTimer
function cacheControls(){
  $('cache').disabled=active || tab.incognito
  $('cache').checked=cfg.cache && !tab.incognito
  $('forget').disabled=active || !stats.here
  $('clearAll').disabled=active || !stats.total
  $('forget').textContent=confirming==='video'?'确认清除此分集？':'清除此分集'
  $('clearAll').textContent=confirming==='all'?'确认清空全部？':'清空全部'
  $('cacheStats').textContent=tab.incognito ? '无痕浏览不保存字幕' : stats.error ? '缓存读取失败' :
    '此分集 '+(stats.here||0)+' 段 · 本机共 '+(stats.total||0)+' 段（含静音段）'
  $('cacheTip').textContent=active ? '停止听译后可以管理缓存。' : '清理会移除所选范围内所有语种和模型的缓存。'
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
  const result=await send('cacheClear',{tabId:tab.id,which,video:stats.video})
  if(result.error) error='清理失败，请重新打开面板'
  else {stats=result;error=''}
  await refresh()
}
$('library').ontoggle=()=>{cancelConfirm();if($('library').open) readStats()}
$('cache').onchange=async()=>{cfg.cache=$('cache').checked;change();await readStats();refresh()}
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
  const rows=last?.rows || [{source:zh?'Welcome to our science class.':'欢迎来到科学课堂。',target:{
    zh:'欢迎来到科学课堂。',en:'Welcome to our science class.',ja:'科学の授業へようこそ。',ko:'과학 수업에 오신 것을 환영합니다.',es:'Bienvenidos a la clase de ciencias.',ar:'مرحبًا بكم في درس العلوم.',pt:'Bem-vindos à aula de ciências.'
  }[cfg.target]}]
  const source=rows.map(r=>r.source).join(' ')
  const target=rows.map(r=>r.target).join(' ')
  $('translation').textContent=cfg.mode==='source'||!target ? source:target
  $('original').textContent=cfg.mode==='both' && target && source!==target ? source:''
  $('engine').textContent=last?.engine || '字幕预览'
}
async function refresh(){
  if(lock) return
  const [s,raw]=await Promise.all([send('state'),valid ? history(false) : null])
  const h=raw?.variant===variantKey(cfg)?raw:null
  if(lock) return
  if(active && !s.doc) await readStats()
  if(lock) return
  active=!!s.doc
  const other=active && tab.id!==s.tabId
  const batch=s.whole || (!active && cfg.cache ? h?.whole : null)
  batchRunning=!!s.whole
  const here=valid && !tab.incognito && !!stats.video && cfg.cache
  $('whole').hidden=batchRunning || other
  $('whole').disabled=!here
  $('whole').textContent=batch?.stage==='complete'?'已缓存整片':batch?'继续翻译整片':'一键翻译整片'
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
  $('toggle').textContent=batchRunning?'停止整片翻译并保留进度':other?'停止另一页的听译':active?'停止听译':'开始听译'
  $('toggle').disabled=!active && !valid
  $('status').textContent=active?(s.sync?s.progress:'采集 · '+(s.busy?'处理中':s.progress)):'未开启'
  $('hint').textContent=error || s.warning || batch?.warning || (other?'任务正在另一个标签页运行。':!valid?'请先打开 B 站视频、番剧或直播播放页。':
    tab.incognito?'无痕窗口不能缓存整片。':!stats.video?'整片翻译仅支持可识别分集的点播视频。':!cfg.cache?'开启本地字幕缓存后可翻译整片。':'')
  for(const key of ['src','target','model','timing','swap']) $(key).disabled=active || key==='swap' && !['zh','en'].includes(cfg.target)
  $('save').disabled=!h?.count && (!stats.available || !cfg.cache)
  $('count').textContent=h?.count?h.count+' 段':''
  const local=h?.local
  $('localStatus').textContent=tab.incognito ? '无痕模式' : !cfg.cache?'已关闭':
    active && !other && local ? (local.error?'缓存异常':!local.enabled?'本页不保存':
      '复用 '+local.restored+' 段 · 新存 '+local.written+' 段') :
    stats.here?'此分集 '+stats.here+' 段':'已开启'
  cacheControls()
  last=h?.last
  paint()
  if(batch){
    $('engine').textContent=other?'另一标签页 · 整片翻译':'整片翻译'
    $('count').textContent=other?'':h?.count+' 段有字幕'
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
async function run(whole){
  cancelConfirm()
  lock=true
  error=''
  $('toggle').disabled=true
  $('whole').disabled=true
  if(whole) $('whole').textContent='正在读取音轨…'
  else $('toggle').textContent=active?'正在停止…':'正在连接…'
  try {
    const result=await send(whole?'whole':active?'stop':'start',{tabId:active&&!whole?null:tab.id,cfg})
    error=result.error || ''
  } catch(e){error=e.message}
  finally {lock=false;await readStats();await refresh()}
}
$('toggle').onclick=()=>run(false)
$('whole').onclick=()=>run(true)
$('save').onclick=async()=>{
  let h=await history(true)
  if(!h?.rows?.length || h.variant!==variantKey(cfg)) h=await send('cacheExport',{tabId:tab.id,cfg})
  if(!h?.rows?.length) {error='当前设置下没有可导出的字幕';return}
  const link=document.createElement('a')
  link.href=URL.createObjectURL(new Blob(['\ufeff',srt(h.rows,cfg.mode)],{type:'text/plain;charset=utf-8'}))
  link.download='听译-'+new Date().toISOString().slice(0,19).replaceAll(':','-')+'.srt'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),5000)
}
await readStats()
await refresh()
setInterval(refresh,900)
