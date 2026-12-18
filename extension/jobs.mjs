// All changes to the persisted queue run on the worker's serialized command
// chain. IndexedDB commits, not a counter or a signed URL, are the resume point.
const alarm='tingyi-queue'
const runtime=chrome.runtime
const ids=[161,162]
const page='https://www.bilibili.com/'
const runner=(op,fields={})=>runtime.sendMessage({to:'runner',op,...fields})
export const exists=async()=> (await runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT']})).length>0
export const running=job=>['running','waiting'].includes(job?.whole?.stage)
export async function getJob(){
  return (await chrome.storage.local.get('batchJob')).batchJob
}
export async function ensureDocument(){
  if(!await exists()) await chrome.offscreen.createDocument({
    url:'audio.html',reasons:['BLOBS','USER_MEDIA'],
    justification:'在后台解码分集音频并生成字幕文件，或处理用户主动开启的标签页音频。'
  })
}
export async function closeIfIdle(){
  if(running(await getJob()) || !await exists()) return
  const audio=await runtime.sendMessage({to:'audio',op:'state'})
  if(!audio?.doc) await chrome.offscreen.closeDocument().catch(()=>{})
}

// Only our own audio ranges and model API requests carry the originating
// Bilibili site. No cookies, user page URLs, or requests from tabs are modified.
function rules(enabled){
  const make=(id,requestDomains,filter,headers)=>({
    id,priority:1,condition:{initiatorDomains:[runtime.id],resourceTypes:['xmlhttprequest'],requestDomains,...filter},
    action:{type:'modifyHeaders',requestHeaders:headers.map(([header,value])=>({header,value,operation:'set'}))}
  })
  return chrome.declarativeNetRequest.updateSessionRules({removeRuleIds:ids,addRules:enabled?[
    make(ids[0],['bilivideo.com','bilivideo.cn'],{urlFilter:'.m4s?'},[['Referer',page]]),
    make(ids[1],['index-translate.bilibili.com'],{regexFilter:'^https://index-translate[.]bilibili[.]com/(api/echo/|v1/chat/completions)'},
      [['Referer',page],['Origin',new URL(page).origin]])
  ]:[]})
}
export async function badge(){
  const job=await getJob()
  const text=running(job) ? job.whole.stage==='waiting'?'等待':job.whole.percent+'%' : ''
  await chrome.action.setBadgeText({text})
}
async function cleanup(){
  await chrome.alarms.clear(alarm)
  await rules(false)
  await closeIfIdle()
}
async function persist(job,foreground){
  await chrome.storage.local.set({batchJob:job})
  if(!foreground) await badge()
}
export async function restoreJob(foreground){
  const job=await getJob()
  if(!running(job)){
    // A shutdown may have interrupted cleanup after the final state was saved.
    if(await chrome.alarms.get(alarm)) await cleanup()
    return
  }
  if(!await chrome.alarms.get(alarm)) await chrome.alarms.create(alarm,{periodInMinutes:1})
  const origins=runtime.getManifest().optional_host_permissions
  if(!await chrome.permissions.contains({origins})){
    await stopJob(foreground,'后台访问权限已关闭，请重新授权后启动。')
    return
  }
  if(await exists() && (await runner('status').catch(()=>null))?.id===job.id) return
  try {
    await rules(true)
    await ensureDocument()
    const result=await runner('run',{job})
    if(result?.id!==job.id) throw Error('后台任务未启动')
  } catch {
    await persist({...job,whole:{...job.whole,stage:'waiting',warning:'后台暂不可用，将自动重试'}},foreground)
  }
}
export async function beginJob(series,cfg,todo,foreground){
  if(running(await getJob())) throw Error('已有分集任务在运行。')
  if(!await chrome.permissions.contains({origins:runtime.getManifest().optional_host_permissions}))
    throw Error('请允许听译在后台访问 B 站接口和音频线路。')
  const episodes=todo.map(({p,cid,duration})=>({p,cid,duration}))
  const job={id:crypto.randomUUID(),series,episodes,cfg:{src:cfg.src,target:cfg.target,model:cfg.model},
    whole:{queue:true,stage:'running',done:0,total:episodes.length,percent:0,results:[],failed:0,
      current:episodes[0].p,selected:episodes.map(e=>e.p)}}
  await persist(job,foreground)
  await restoreJob(foreground)
  return {started:true}
}
export async function stopJob(foreground,warning=''){
  const job=await getJob()
  if(!running(job)) return
  await persist({...job,whole:{...job.whole,stage:'stopped',warning}},foreground)
  if(await exists()) await runner('cancel',{id:job.id}).catch(()=>{})
  await cleanup()
}
export async function progress(m,sender,foreground){
  if(sender.url!==runtime.getURL('audio.html')) return
  const job=await getJob()
  if(job?.id!==m.id || !running(job)) return
  const updated={...job,whole:m.whole}
  await persist(updated,foreground)
  if(!running(updated)) await cleanup()
}
export function registerRecovery(enqueue){
  const wake=()=>enqueue({op:'recoverQueue'}).catch(()=>{})
  chrome.runtime.onStartup.addListener(wake)
  chrome.runtime.onInstalled.addListener(wake)
  chrome.alarms.onAlarm.addListener(a=>{if(a.name===alarm) wake()})
  chrome.permissions.onRemoved.addListener(wake)
  wake()
}
