import {step} from './dash.mjs'

function wait(ms,signal){
  signal.throwIfAborted()
  return new Promise((resolve,reject)=>{
    const abort=()=>{clearTimeout(timer);reject(signal.reason)}
    const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve()},ms)
    signal.addEventListener('abort',abort,{once:true})
  })
}

// Independent of the playhead. Only blocks acknowledged by IndexedDB count
// toward completion. Restarting simply rebuilds the queue from the holes.
export class WholeVideo {
  constructor(options){
    Object.assign(this,options)
    this.sleep=options.sleep || wait
    this.total=Math.ceil(this.track.duration/step)
    this.todo=[]
    this.saved=new Set()
    this.rows=new Map()
    this.stage='running'
    this.cursor=0
    this.busy=0
    this.failed=0
    this.failuresInRow=0
    this.echoOnly=0
    this.cooldown=0
    this.warning=''
    this.showing=null
  }
  status(){
    const done=this.saved.size
    const percent=Math.floor(done*100/this.total)
    const whole={stage:this.stage,total:this.total,done,restored:this.restored,
      percent,failed:this.failed,echoOnly:this.echoOnly,warning:this.warning}
    return {sync:true,whole,warning:this.warning,busy:this.busy,progress:'整片翻译 '+percent+'%'}
  }
  start(blocks=[]){
    for(const {id,start,end,rows,engine} of blocks){
      if(!Number.isInteger(id) || id<0 || id>=this.total) continue
      this.track.cuts.set(id*step,Math.round(start*16000))
      this.track.cuts.set(Math.min((id+1)*step,this.track.duration),Math.round(end*16000))
      this.saved.add(id)
      this.rows.set(id,{rows,engine})
      if(rows.length && engine==='Index-Echo' && this.cfg.model!=='echo') this.echoOnly++
    }
    this.restored=this.saved.size
    for(let i=0;i<this.total;i++) if(!this.saved.has(i)) this.todo.push(i)
    this.video?.pause()
    this.report(this.status().whole)
    if(this.video) this.timer=setInterval(()=>this.tick(),150)
    this.finished=this.run()
  }
  async run(){
    try {
      await Promise.all(Array.from({length:this.concurrency ?? 2},()=>this.worker()))
    } catch {
      if(this.life.signal.aborted) return
      this.warning='任务中断，已保存的部分可以继续使用'
    }
    if(this.life.signal.aborted) return
    this.stage=this.saved.size===this.total ? 'complete' : 'partial'
    if(this.stage==='complete') this.warning=''
    else if(!this.warning) this.warning='仍有片段未保存，请继续翻译'
    this.report(this.status().whole)
  }
  tick(){
    // The user may choose to watch during processing. Seeking never changes the queue.
    const t=this.video.currentTime
    const id=Math.floor(t/step)
    let row,engine
    if(!this.video.paused && !this.video.seeking && !this.video.ended){
      for(let n=id-1;n<=id+1;n++){
        const block=this.rows.get(n)
        row=block?.rows.find(r=>r.start<=t && t<r.end)
        if(row) {engine=block.engine;break}
      }
    }
    if(row!==this.showing){
      this.showing=row
      this.render(row,engine)
    }
  }
  stop(){
    if(this.stage==='running') this.stage='stopped'
    clearInterval(this.timer)
    this.life.abort()
  }
  async worker(){
    const signal=this.life.signal
    while(!signal.aborted && !this.halt && this.cursor<this.todo.length){
      const id=this.todo[this.cursor++]
      this.busy++
      try {
        await this.process(id,signal)
        this.failuresInRow=0
      } catch(e) {
        if(signal.aborted) return
        this.failed++
        this.failuresInRow++
        if(e.storage) this.storageFailed=true
        if(e.storage || this.failuresInRow>=3) this.halt=true
        this.warning=e.storage ? '本地缓存写入失败，请检查浏览器存储空间' :
          '部分片段失败，重新启动可补译；音轨过期时请刷新视频页'
      } finally {this.busy--}
      if(!signal.aborted) this.report(this.status().whole)
    }
  }
  async process(id,signal){
    let clip,result
    for(let attempt=0;attempt<3;attempt++){
      const delay=this.cooldown-Date.now()
      if(delay>0) await this.sleep(delay,signal)
      signal.throwIfAborted()
      if(this.halt) throw Error('任务暂停')
      try {
        clip??=await this.track.clip(id,signal)
        signal.throwIfAborted()
        result=await this.transcribe(clip,this.cfg,this.api,signal)
        if(result.rows.some(r=>!r.target?.trim())) throw Error('译文为空')
        if(result.limited) this.cooldown=Date.now()+15000
        break
      } catch(e) {
        signal.throwIfAborted()
        if(e.status===429) this.cooldown=Date.now()+15000
        if(attempt===2) throw e
        this.warning=e.status===429?'服务限流，稍后自动重试':'正在重试第 '+(id+1)+' 段'
        await this.sleep(1500*(attempt+1),signal)
      }
    }
    signal.throwIfAborted()
    const {rows,engine}=result
    const ok=await this.store(id,rows,engine,clip.start,clip.end)
    if(!ok) throw Object.assign(Error('写入失败'),{storage:true})
    this.saved.add(id)
    this.rows.set(id,{rows,engine})
    if(result.fallback) this.echoOnly++
    if(!this.failed) this.warning=''
  }
}
