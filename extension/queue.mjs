import {WholeVideo} from './whole.mjs'
import {openEpisode} from './dash.mjs'
import {transcribe} from './ahead.mjs'

// One episode and one block at a time, leaving capacity for foreground playback.
export class EpisodeQueue {
  constructor({items,cfg,api,load,store,report,open=openEpisode,recognize=transcribe,href,check}){
    Object.assign(this,{items,cfg,api,load,store,report,open,recognize,href,check})
    this.results=[]
    this.stage='running'
    this.echoOnly=0
    this.warning=''
  }
  status(){
    const total=this.items.length,done=this.results.length
    const current=this.current,part=current?.status().whole
    const fraction=part ? part.done/part.total : 0
    const percent=Math.floor(100*(done+fraction)/total)
    const whole={queue:true,stage:this.stage,total,done,percent,results:[...this.results],
      selected:this.items.map(item=>item.p),current:this.item?.p,
      segments:part?.done || 0,segmentTotal:part?.total || 0,
      echoOnly:this.echoOnly+(part?.echoOnly || 0),
      failed:this.results.filter(r=>r.state==='failed').length,
      skipped:this.results.filter(r=>r.state==='skipped').length,
      warning:this.warning || part?.warning || ''}
    return {sync:true,whole,progress:'分集翻译 '+percent+'%'}
  }
  emit(){
    if(this.stage!=='stopped') this.report(this.status().whole)
  }
  stop(){
    if(this.stage==='running') this.stage='stopped'
    this.current?.stop()
    this.life?.abort()
  }
  async run(){
    for(const item of this.items){
      if(this.stage!=='running') return
      this.item=item
      this.life=new AbortController()
      const {signal}=this.life
      this.emit()
      let result
      try {
        const skip=await this.check?.(item,signal)
        signal.throwIfAborted()
        if(skip){
          this.results.push({p:item.p,state:'skipped'})
          this.item=null
          continue
        }
        const track=await this.open(this.href,item,signal)
        signal.throwIfAborted()
        const cached=await this.load(item,track)
        signal.throwIfAborted()
        if(cached.error) throw Object.assign(Error('本地缓存读取失败'),{storage:true})
        if(cached.skip) result={state:'skipped'}
        else {
          const job=this.current=new WholeVideo({
            cfg:this.cfg,api:this.api,life:this.life,track,transcribe:this.recognize,concurrency:1,
            report:()=>this.emit(),
            store:(id,rows,engine,start,end)=>this.store(item,track,{id,rows,engine,start,end})
          })
          job.start(cached.blocks)
          await job.finished
          signal.throwIfAborted()
          this.echoOnly+=job.echoOnly
          if(job.storageFailed) throw Object.assign(Error('本地缓存写入失败'),{storage:true})
          if(job.stage!=='complete' && globalThis.navigator?.onLine===false)
            throw Object.assign(Error('等待网络恢复'),{retry:true})
          result=job.stage==='complete' ? {state:job.restored===job.total?'skipped':'complete'} :
            {state:'failed',reason:'部分片段未完成'}
        }
      } catch(e) {
        if(signal.aborted) return
        if(e.retry) {this.stage='waiting';this.warning='网络暂不可用，将自动重试';this.emit();return}
        if(e.storage) this.warning='缓存异常，已暂停后续分集，请检查浏览器存储空间。'
        result={state:'failed',reason:e.storage?'缓存读写失败':'音轨不可用或读取失败'}
      } finally {
        this.current?.stop()
        this.life.abort()
        this.current=null
      }
      this.results.push({p:item.p,...result})
      this.item=null
      if(this.warning) break
    }
    if(this.stage!=='running') return
    this.stage=this.results.some(r=>r.state==='failed')?'partial':'complete'
    this.emit()
  }
}
