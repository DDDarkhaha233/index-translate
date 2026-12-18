import {Segmenter,wav} from './segments.mjs'
import {cues} from './cues.mjs'
import {langs} from './common.mjs'
let session
const notify = (s,op,data)=>chrome.runtime.sendMessage({to:'worker',op,tabId:s.tabId,doc:s.doc,data}).catch(()=>{})
function state(){
  if(!session) return {}
  const {tabId,doc,progress,warning,pending,queue}=session
  return {tabId,doc,progress,warning,busy:pending+queue.length}
}
function clear(s){
  s.controller.abort()
  s.controller=new AbortController()
  s.queue=[]
  s.segmenter.reset()
}
function stop(){
  const s=session
  session=null
  if(!s) return
  clear(s)
  s.stream?.getTracks().forEach(t=>t.stop())
  s.context?.close().catch(()=>{})
}
function updateTiming(s,t) {
  if(t.reset) {
    clear(s)
    s.progress='等待声音'
  } else if(!s.timing.paused && t.paused) {
    s.timing={...t,at:performance.now()}
    s.segmenter.flush()
  }
  s.timing={...t,at:performance.now()}
}
async function start(m) {
  stop()
  const s=session={tabId:m.tabId,doc:m.doc,cfg:m.cfg,queue:[],pending:0,seq:0,progress:'等待声音',
    controller:new AbortController(),cooldown:0,timing:{...m.timing,at:performance.now()}}
  s.segmenter=new Segmenter(frames=>{
    if(performance.now()<s.cooldown) return
    const {time,rate,at,paused}=s.timing
    const end=time+(paused ? 0 : (performance.now()-at)*rate/1000)
    const duration=frames.length/50
    const clip={id:++s.seq,start:Math.max(0,end-duration*rate),rate,duration,blob:wav(frames)}
    if(s.queue.length>=2) {
      s.queue.shift()
      s.warning='识别积压，已跳过较早的片段'
    }
    s.queue.push(clip)
    drain(s)
  })
  s.stream=await navigator.mediaDevices.getUserMedia({
    video:false,audio:{mandatory:{chromeMediaSource:'tab',chromeMediaSourceId:m.id}}
  })
  s.stream.getAudioTracks()[0].onended=()=>notify(s,'stop')
  const ctx=s.context=new AudioContext()
  const source=ctx.createMediaStreamSource(s.stream)
  source.connect(ctx.destination)
  await ctx.resume()
  await ctx.audioWorklet.addModule('frames.js')
  const node=s.node=new AudioWorkletNode(ctx,'frames',{numberOfOutputs:0})
  node.port.onmessage=({data})=>{
    if(session!==s || s.timing.paused) return
    if(m.ranges?.length){
      const {time,at,rate}=s.timing
      const now=time+(performance.now()-at)*rate/1000
      if(m.ranges.some(([a,b])=>now>=a-.1 && now<b+.1)){
        if(s.segmenter.voiced) s.segmenter.flush()
        s.progress='本地字幕'
        return
      }
    }
    s.segmenter.add(data)
    if(!s.pending) s.progress=s.segmenter.voiced ? '正在听取' : '等待声音'
  }
  source.connect(node)
  return state()
}
function drain(s){
  if(s!==session || !s.queue.length || s.pending>=2) return
  const clip=s.queue.shift()
  const signal=s.controller.signal
  s.pending++
  s.progress='正在识别'
  processClip(s,clip,signal).catch(e=>{
    if(signal.aborted) return
    s.warning=e.name==='TimeoutError' ? '语音服务超时，继续下一段' : '识别失败 · '+e.message
    if(e.status===429) {
      s.cooldown=performance.now()+15000
      s.queue=[]
    }
    notify(s,'push',{op:'notice',text:s.warning})
  }).finally(()=>{
    s.pending--
    if(!s.pending) s.progress='等待声音'
    drain(s)
  })
}
async function call(s,fields){
  const result=await notify(s,'push',{op:'request',...fields})
  if(!result || result.error) throw Object.assign(new Error(result?.error || '连接已断开'),{status:result?.status})
  return result.value
}
async function processClip(s,clip,signal){
  const bytes=new Uint8Array(await clip.blob.arrayBuffer())
  let raw=''
  for(let i=0;i<bytes.length;i+=8192) raw+=String.fromCharCode(...bytes.subarray(i,i+8192))
  if(signal.aborted) return
  const echo=await call(s,{audio:btoa(raw)})
  if(signal.aborted) return
  const rows=cues(clip,echo)
  if(!rows.length) return
  s.warning=''
  const publish=(rows,engine)=>notify(s,'push',{op:'caption',id:clip.id,rows,engine,
    start:clip.start,end:clip.start+clip.rate*clip.duration})
  await publish(rows,'Index-Echo')
  if(s.cfg.model==='echo' || signal.aborted || s.cfg.src===s.cfg.target) return
  try {
    const translated=await call(s,{text:rows.map(r=>r.source).join('\n'),langs})
    if(!signal.aborted) await publish(cues(clip,echo,translated),'Index-Translate')
  } catch(e) {
    if(!signal.aborted) s.warning='文本翻译暂不可用，已保留 Echo 译文'
  }
}
chrome.runtime.onMessage.addListener((m,sender,reply)=>{
  if(m.to!=='audio') return
  if(m.op==='start'){
    start(m).then(reply,e=>{stop();reply({error:e.message})})
    return true
  }
  if(m.op==='stop') stop()
  if(m.op==='timing' && session && sender.documentId===session.doc) updateTiming(session,m.timing)
  reply(state())
})
