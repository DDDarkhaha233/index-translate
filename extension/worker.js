import {supported} from './common.mjs'
import {videoId,scopeFor,loadBlocks,writeBlock,counts,erase,coverage,cachedCues,readImported,saveImported,eraseImported,
  seriesOf,seriesBlocks,episodeCache,variantKey} from './cache.mjs'
import {parseSrt} from './srt.mjs'
import {partFromUrl} from './sources.mjs'
const runtime = chrome.runtime
const exists = async () => (await runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT']})).length > 0
const send = (op,fields={}) => runtime.sendMessage({to:'audio',op,...fields})
const overlay = (s,msg) => chrome.tabs.sendMessage(s.tabId,msg,{documentId:s.doc})
async function state(detail=false) {
  // Session storage tracks the active document, independently of cached captions.
  const {ahead}=await chrome.storage.session.get('ahead')
  if(ahead) {
    if(!detail) return ahead
    const progress=await overlay(ahead,{op:'progress'}).catch(()=>null)
    if(progress?.sync) return {...ahead,...progress}
    enqueue({op:'stop',tabId:ahead.tabId,doc:ahead.doc})
    return {}
  }
  return await exists() ? await send('state') : {}
}
let chain = Promise.resolve()

async function stop(s,reason='') {
  if (!s?.doc) return
  if(s.sync) await chrome.storage.session.remove('ahead')
  else await send('stop').catch(()=>{})
  await overlay(s,{op:'end',reason}).catch(()=>{})
  await chrome.action.setBadgeText({text:''})
  if(!s.sync) await chrome.offscreen.closeDocument().catch(()=>{})
}
async function capture(s,cfg,timing,fallback,cache) {
  if (!await exists()) await chrome.offscreen.createDocument({
    url:'audio.html', reasons:['USER_MEDIA'],
    justification:'获取用户开启的标签页音频，分段生成字幕并保留原声。'
  })
  const id = await chrome.tabCapture.getMediaStreamId({targetTabId:s.tabId})
  const response = await send('start',{...s,id,cfg,timing,ranges:coverage(cache.blocks)})
  if (response?.error || !response?.doc) throw Error(response?.error || '音频采集启动失败')
  await overlay(s,{op:'ready',fallback,cache})
  return response
}
async function readCache(tab,cfg,timing) {
  const scope=scopeFor(tab,cfg,timing)
  if(!scope) return {blocks:[]}
  try {
    const blocks=await loadBlocks(scope)
    return {scope,blocks:timing.sync ? blocks.filter(b=>typeof b.id==='number') : blocks}
  } catch {
    return {blocks:[],error:true}
  }
}
async function cacheWrite(m,sender){
  if(!sender.tab || sender.tab.incognito || !m.scope || !m.scope.video ||
    videoId(sender.url)!==m.scope.video) return {saved:false}
  return {saved:await writeBlock(m.scope,m.block)}
}
async function cacheMenu(m,sender,active){
  if(sender.url!==runtime.getURL('popup.html')) throw Error('请从扩展面板管理缓存')
  const tab=await chrome.tabs.get(m.tabId)
  if(tab.incognito) return {private:true}
  const video=videoId(tab.url)
  if(m.op==='cacheExport'){
    if(!video || video!==m.video || !m.cfg?.cache) return {rows:[]}
    return {rows:m.imported ? await readImported(video) : await cachedCues(video,m.cfg)}
  }
  if(m.op==='cacheClear'){
    if(active.doc) throw Error('请先停止听译再清理')
    if(m.which!=='all' && (!['video','srt'].includes(m.which) || !video || video!==m.video)) throw Error('请在当前视频重新打开面板')
    if(m.which==='srt') await eraseImported(video)
    else await erase(m.which==='all' ? null : video)
    await chrome.action.setBadgeText({tabId:tab.id,text:null})
    await chrome.tabs.sendMessage(tab.id,{op:'cacheCleared'},{frameId:0}).catch(()=>{})
  }
  const stats=await counts(video)
  const available=stats.here && m.cfg?.cache ? (await cachedCues(video,m.cfg)).length : 0
  const imported=stats.here ? (await readImported(video)).length : 0
  return {...stats,video,available,imported}
}
async function queueCache(m,sender){
  const {ahead:s}=await chrome.storage.session.get('ahead')
  const item=s?.episodes?.find(e=>e.p===m.p)
  if(!item || sender.documentId!==s.doc || sender.tab?.id!==s.tabId || sender.tab.incognito ||
    m.token!==s.jobId || seriesOf(videoId(sender.url))!==s.series ||
    !Number.isFinite(m.duration) || Math.abs(m.duration-item.duration)>=1.6 ||
    /^\d+/.exec(m.track)?.[0]!==item.cid) throw Error('分集任务已变化')
  const scope={video:s.series+'/p'+item.p,variant:s.variant,duration:m.duration,track:m.track}
  if(m.block) return {saved:await writeBlock(scope,m.block)}
  if((await readImported(scope.video)).length) return {skip:true}
  return {blocks:(await loadBlocks(scope)).filter(b=>typeof b.id==='number')}
}

async function episodes(m,sender,active){
  if(sender.url!==runtime.getURL('popup.html')) throw Error('请从听译面板操作。')
  const tab=await chrome.tabs.get(m.tabId)
  const series=seriesOf(videoId(tab.url))
  if(!tab.active || !series || series!==m.series || tab.incognito || !partFromUrl(tab.url))
    throw Error('请在普通窗口打开 BV 或 av 视频播放页。')
  if(!m.cfg.cache) throw Error('请先开启「自动保存并复用字幕」。')
  if(active.doc) throw Error('请先停止当前任务。')
  const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:async()=>{
    try {
      const {episodeList}=await import(chrome.runtime.getURL('sources.mjs'))
      return await episodeList(location.href,AbortSignal.timeout(8000))
    } catch {return null}
  }})
  const list=frame?.result
  if(!list?.length) throw Error('暂时无法读取分集列表，请刷新视频页重试。')
  const current=await chrome.tabs.get(tab.id)
  if(seriesOf(videoId(current.url))!==series) throw Error('视频已切换，请重新打开面板。')
  const items=episodeCache(list,series,m.cfg,await seriesBlocks(series))
  if(m.op==='episodeList') return {items}
  const selected=new Map(m.selection.map(({p,cid})=>[p,cid]))
  const chosen=items.filter(e=>selected.get(e.p)===e.cid)
  if(chosen.length!==selected.size) throw Error('分集列表已变化，请重新选择。')
  const todo=chosen.filter(e=>!e.local && !e.complete)
  if(!todo.length) throw Error('所选分集已有字幕，无需重复翻译。')
  const s={tabId:tab.id,doc:frame.documentId,sync:true,series,jobId:crypto.randomUUID(),
    variant:variantKey(m.cfg),episodes:todo.map(({p,cid,duration})=>({p,cid,duration}))}
  await chrome.action.setBadgeText({tabId:tab.id,text:null})
  await chrome.scripting.executeScript({target:{tabId:tab.id,documentIds:[s.doc]},files:['api.js','overlay.js']})
  try {
    const response=await overlay(s,{op:'queueInit',cfg:m.cfg,jobId:s.jobId,items:todo})
    if(!response?.ok) throw Error('请等待播放器加载完成后重试。')
    await chrome.storage.session.set({ahead:s})
    await chrome.action.setBadgeBackgroundColor({color:'#006956'})
    await chrome.action.setBadgeText({text:'0%'})
    const started=await overlay(s,{op:'queueRun'})
    if(!started?.ok) throw Error('无法启动分集翻译，请刷新视频页。')
    return {started:true}
  } catch(e){await stop(s);throw e}
}
async function control(m,sender) {
  const active = await state()
  if(m.op==='episodeList' || m.op==='queueStart') return episodes(m,sender,active)
  if(m.op==='wholeProgress'){
    if(!m.token || m.token!==active.jobId || active.doc!==sender.documentId) return {}
    const p=m.progress
    if(p.stage==='running'){
      await chrome.action.setBadgeText({text:p.percent+'%'})
    } else {
      const complete=p.stage==='complete'
      await stop(active,p.queue ? (complete?'分集翻译已完成，字幕已缓存':'部分分集未完成，已保留进度') :
        complete?'整片字幕已保存 · 可开始听译或导出 SRT':'部分字幕已保存 · 可继续翻译')
      await chrome.action.setBadgeText({tabId:active.tabId,text:complete?'完成':'续译'}).catch(()=>{})
    }
    return {}
  }
  if(['cacheClear','cacheInfo','cacheExport'].includes(m.op)) return cacheMenu(m,sender,active)
  if (m.op === 'stop') {
    if (m.tabId == null || (active.tabId === m.tabId && (!m.doc || m.doc === active.doc))) await stop(active,m.reason)
    return {}
  }
  if (m.op === 'style') {
    if (active.doc) await overlay(active,m)
    return {}
  }
  if(m.op==='fallback' && active.sync && sender.documentId===active.doc){
    const s={tabId:active.tabId,doc:active.doc}
    await chrome.storage.session.remove('ahead')
    try {
      const cache=await readCache(sender.tab,m.cfg,m.timing)
      return await capture(s,m.cfg,m.timing,true,cache)
    } catch {
      await stop(s,'无法继续预读，请重新开启听译')
      return {}
    }
  }
  const whole=m.op==='whole',imported=m.op==='srt'
  if ((!whole && !imported && m.op !== 'start') || sender.url!==runtime.getURL('popup.html')) return {}
  if (active.doc && !(whole && !active.jobId && active.tabId===m.tabId)) throw Error('已有标签页正在听译，请先停止。')
  const tab = await chrome.tabs.get(m.tabId)
  if (!tab.active || !supported(tab.url)) throw Error('请切换到 B 站视频播放页再试。')
  let rows
  if(imported){
    if(tab.incognito || !m.cfg.cache || !m.video || videoId(tab.url)!==m.video)
      throw Error('请在普通窗口打开目标分集，启用缓存后重新打开面板。')
    rows=m.text===undefined ? await readImported(m.video) : parseSrt(m.text)
    if(!rows.length) throw Error('本集尚未导入字幕，请重新选择 SRT 文件。')
  }
  if(whole && (!videoId(tab.url) || tab.incognito || !m.cfg.cache))
    throw Error('整片翻译需要普通点播视频和本地缓存。')
  if(active.doc) await stop(active)
  await chrome.action.setBadgeText({tabId:tab.id,text:null})
  const [frame] = await chrome.scripting.executeScript({target:{tabId:tab.id},files:imported ? ['overlay.js'] : ['api.js','overlay.js']})
  const s = {tabId:tab.id,doc:frame.documentId}
  if(whole) s.jobId=crypto.randomUUID()
  try {
    const timing = await overlay(s,{op:'init',cfg:m.cfg,jobId:s.jobId,imported})
    if (!timing) throw Error('没找到播放器，请先播放视频再试。')
    if(imported){
      // No DASH lookup, tab capture, audio processing or translation, even in gaps.
      if(videoId((await chrome.tabs.get(tab.id)).url)!==m.video) throw Error('分集已切换，请重新打开面板。')
      if(m.text!==undefined) await saveImported(m.video,rows)
      s.sync=true
      s.imported=true
      await chrome.storage.session.set({ahead:s})
      const result=await overlay(s,{op:'ready',imported:rows})
      if(!result?.loaded) throw Error('视频已切换，请重新打开面板。')
      await chrome.action.setBadgeBackgroundColor({color:'#006956'})
      await chrome.action.setBadgeText({text:'SRT'})
      return s
    }
    if(whole && !timing.sync) throw Error(timing.trackError || '未找到可预读的音轨，请等视频加载后重试。')
    const cache=await readCache(tab,m.cfg,timing)
    if(whole && !cache.scope) throw Error('无法读取本地缓存，整片翻译未启动。')
    let response
    if(timing.sync) {
      s.sync=true
      await chrome.storage.session.set({ahead:s})
      await overlay(s,{op:'ready',sync:true,cache})
      response=s
    } else response=await capture(s,m.cfg,timing,m.cfg.timing!=='live',cache)
    await chrome.action.setBadgeBackgroundColor({color:'#006956'})
    await chrome.action.setBadgeText({text:whole?'0%':'译'})
    return response
  } catch(e) {
    await stop(s)
    throw e
  }
}
function enqueue(m,sender={}) {
  const result = chain.then(()=>control(m,sender))
  chain = result.catch(()=>{})
  return result
}
runtime.onMessage.addListener((m,sender,reply)=>{
  if(m.to !== 'worker') return
  let task
  if(m.op === 'state') task = state(true)
  else if(m.op==='queueCache') task=queueCache(m,sender)
  else if(m.op==='cacheWrite') task=cacheWrite(m,sender)
  else if(m.op === 'push') task = overlay(m,m.data).catch(()=>{
    enqueue({op:'stop',tabId:m.tabId,doc:m.doc})
  })
  else task = enqueue(m,sender)
  task.then(r=>reply(r || {}),e=>reply({error:e.message}))
  return true
})
chrome.tabs.onRemoved.addListener(tabId=>{enqueue({op:'stop',tabId})})
chrome.tabs.onUpdated.addListener((tabId,change)=>{
  if(change.status==='loading') chrome.action.setBadgeText({tabId,text:null}).catch(()=>{})
  if(change.status==='loading' || (change.url && !supported(change.url))) enqueue({op:'stop',tabId})
})
