import {openTrack,step} from './dash.mjs'
import {langs} from './common.mjs'
import {wav} from './segments.mjs'
import {cues} from './cues.mjs'
import {WholeVideo} from './whole.mjs'

export async function prepare(options){
  const life=new AbortController()
  const timeout=setTimeout(()=>life.abort(Error('预读连接超时，请稍后重试')),15000)
  try {
    const track=await openTrack(options.video,life.signal)
    if(options.whole) return new WholeVideo({...options,track,life,transcribe})
    return new Ahead({...options,track,life})
  } catch(e) {
    life.abort()
    throw e
  } finally {clearTimeout(timeout)}
}

export function slotAt(track,t){
  const count=Math.ceil(track.duration/step)
  let id=Math.max(0,Math.min(count-1,Math.floor(t/step)))
  const cut=n=>(track.cuts.get(n*step) ?? n*step*16000)/16000
  if(id>0 && t<cut(id)) id--
  else if(id+1<count && t>=cut(id+1)) id++
  return id
}

export class Ahead {
  constructor(options){
    Object.assign(this,options)
    this.done=new Map()
    this.jobs=new Map()
    this.retry=new Map()
    this.warning=''
    this.cooldown=0
    this.showing=null
    this.warming=false
    this.waited=false
  }
  start(blocks=[]){
    // Restore both sides of each quiet cut before deciding which slots are missing.
    for(const block of blocks) {
      const {id,start,end,rows,engine}=block
      this.track.cuts.set(id*step,Math.round(start*16000))
      this.track.cuts.set(Math.min((id+1)*step,this.track.duration),Math.round(end*16000))
      this.done.set(id,{end,rows,engine,cached:true})
    }
    this.timer=setInterval(()=>this.tick(),75)
    this.tick('start')
  }
  stop(resume=true){
    clearInterval(this.timer)
    this.life.abort()
    this.jobs.clear()
    this.release(resume)
  }
  status(){
    const t=this.video.currentTime
    let end=t
    for(let i=slotAt(this.track,t);this.done.has(i);i++) end=this.done.get(i).end
    const ahead=Math.max(0,Math.floor(end-t))
    const progress=this.warming ? '正在准备字幕' : ahead ? '已预读 '+ahead+' 秒' : this.jobs.size ? '正在预读' : '同步字幕'
    return {progress,ahead,busy:this.jobs.size,warning:this.warning,sync:true}
  }
  warm(){
    const v=this.video
    if(this.cfg.timing!=='sync' || this.waited || v.paused || v.ended || this.warming) return
    this.warming=this.waited=true
    this.releaseBy=performance.now()+10000
    v.pause()
    this.message('正在准备同步字幕 · 点播放可跳过等待')
  }
  release(resume){
    if(!this.warming) return
    this.warming=false
    this.message('')
    this.showing=null
    if(resume && this.video.paused && !this.video.ended && this.video.isConnected)
      this.video.play().catch(()=>this.message('字幕已就绪，请点击播放'))
  }
  tick(event){
    if(this.life.signal.aborted) return
    const v=this.video
    const t=v.currentTime
    if(!Number.isFinite(t)) return
    if(event==='play' && this.warming) this.release(false)
    if(event==='seeking' || v.seeking){
      this.waited=this.warming
      this.showing=null
      if(!this.warming) this.message('')
      else if(performance.now()>=this.releaseBy) this.release(true)
      return
    }
    const id=slotAt(this.track,t)
    const now=performance.now()
    const rate=Math.max(.5,Math.min(3,v.playbackRate||1))
    const through=Math.min(this.track.duration,t+Math.max(12,14*rate))
    const last=Math.min(Math.ceil(this.track.duration/step)-1,Math.floor(through/step))
    if(event==='seeked'){
      for(const [n,job] of this.jobs){
        if(n<id-1 || n>last){
          job.abort()
          this.jobs.delete(n)
        }
      }
      if(this.warming) this.releaseBy=now+10000
    }
    if(!v.ended && now>=this.cooldown) {
      // Two in flight at most. A paused player fills only its current window.
      for(let n=id;n<=last && this.jobs.size<2;n++) {
        if(this.done.has(n) || this.jobs.has(n) || this.retry.get(n)>now) continue
        if(v.paused && !this.warming && this.retry.has(n)) continue
        this.launch(n)
      }
    }
    const current=this.done.get(id)
    const ready=current && (current.cached || current.end>=t+Math.min(3*rate,step-1) ||
      current.end>=this.track.duration-.05 || this.done.has(id+1))
    if(!ready && (event==='start' || event==='seeked' || event==='play') && now>=this.cooldown) this.warm()
    if(this.warming && (ready || now>=this.releaseBy || now<this.cooldown)) this.release(true)
    if(this.warming) return
    const row=!v.ended ? current?.rows.find(r=>r.start<=t && t<r.end) : undefined
    if(row!==this.showing){
      this.showing=row
      this.render(row,current?.engine)
    }
  }
  launch(id){
    const job=new AbortController()
    const signal=AbortSignal.any([job.signal,this.life.signal])
    this.jobs.set(id,job)
    this.process(id,signal).catch(e=>{
      if(signal.aborted) return
      const now=performance.now()
      this.retry.set(id,now+6000)
      this.warning=e.status===429 ? '请求频繁，稍后自动恢复' : '识别暂时失败，将自动重试'
      if(e.status===429) this.cooldown=now+15000
    }).finally(()=>{
      if(this.jobs.get(id)===job) this.jobs.delete(id)
    })
  }
  async process(id,signal){
    let clip
    try {
      clip=await this.track.clip(id,signal)
    } catch {
      if(!signal.aborted) this.fallback()
      return
    }
    signal.throwIfAborted()
    const save=(rows,engine)=>{
      this.done.set(id,{end:clip.end,rows,engine})
      this.retry.delete(id)
      this.store(id,rows,engine,clip.start,clip.end)
    }
    this.warning=''
    const result=await transcribe(clip,this.cfg,this.api,signal,save)
    signal.throwIfAborted()
    if(result.fallback) this.warning='文本翻译暂不可用，保留 Echo 译文'
    if(!result.previewed) save(result.rows,result.engine)
  }
}

// Live playback can display Echo immediately. A complete-video job commits only
// the final version, so stopping it cannot mark an unfinished request complete.
export async function transcribe(clip,cfg,api,signal,preview){
  if(!clip.frames.length) return {rows:[],engine:''}
  const echo=await api.recognize(wav(clip.frames),cfg,signal)
  signal.throwIfAborted()
  if(!Array.isArray(echo?.segs) && typeof echo?.zh!=='string') throw Error('语音服务未返回识别结果')
  const rows=cues(clip,echo)
  const initial={rows,engine:'Index-Echo'}
  if(!rows.length || cfg.model==='echo') return initial
  preview?.(rows,initial.engine)
  try {
    const text=rows.map(r=>r.source.replace(/\s+/g,' ')).join('\n')
    const translation=await api.translate(text,cfg,signal,langs)
    signal.throwIfAborted()
    // Never collapse timed lines when a model joins sentences.
    const lines=translation.trim().split(/\n+/).map(line=>line.trim())
    if(lines.length===rows.length && lines.every(Boolean))
      return {rows:rows.map((row,i)=>({...row,target:lines[i]})),engine:'Index-Translate'}
  } catch(e) {
    signal.throwIfAborted()
    if(e.status===429) initial.limited=true
  }
  return {...initial,fallback:true,previewed:!!preview}
}
