import {assetOf,candidates,episodeSources} from './sources.mjs'
export {audioUrls} from './sources.mjs'

function check(ok) {
  if (!ok) throw Error('音轨格式不支持预读')
}

// ISO BMFF: the first SIDX offset is relative to the end of the box.
// Keep the timebase in integer ticks to avoid accumulating rounded durations.
export function parseIndex(bytes) {
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  const u32=p=>v.getUint32(p)
  const u64=p=>Number(v.getBigUint64(p))
  let pos=0,moov=false
  for(;;){
    check(pos+8<=bytes.length)
    const type=u32(pos+4)
    const header=u32(pos)===1 ? 16:8
    const size=header===16?u64(pos+8):u32(pos)
    check(size>=header && pos+size<=512*1024)
    if(pos+size>bytes.length) return {need:pos+size+16}
    if(type===0x6d6f6f76) moov=true
    if(type!==0x73696478) {pos+=size;continue}
    check(moov)
    const init=bytes.slice(0,pos)
    const tags=new TextDecoder('latin1').decode(init)
    check(tags.includes('soun') && tags.includes('mp4a') && !/enca|pssh|tenc/.test(tags))
    const end=pos+size
    const p=pos+header
    const version=v.getUint8(p)
    const scale=u32(p+8)
    check(version<=1 && scale>0)
    let ticks=version ? u64(p+12):u32(p+12)
    let offset=end+(version ? u64(p+20):u32(p+16))
    const table=p+(version?32:24)
    const count=v.getUint16(table-2)
    check(count && table+count*12<=end && ticks/scale<1)
    const parts=[]
    for(let n=0;n<count;n++){
      const ref=table+n*12
      const length=u32(ref),duration=u32(ref+4)
      // Excludes nested indexes, huge responses and unexpected time scales.
      check(length>0 && length<=2*1024*1024 && duration>0 && duration/scale<=20 &&
        Number.isSafeInteger(offset+length))
      const start=ticks/scale
      ticks+=duration
      parts.push({offset,length,start,end:ticks/scale})
      offset+=length
    }
    return {init,parts,duration:ticks/scale}
  }
}

async function read(url,offset,length,signal,timeout=4800){
  const response=await fetch(url,{headers:{Range:'bytes='+offset+'-'+(offset+length-1)},
    signal:AbortSignal.any([signal,AbortSignal.timeout(timeout)]),credentials:'omit',redirect:'error'})
  if(response.status!==206) {
    response.body?.cancel().catch(()=>{})
    throw Error('音轨无法分段读取')
  }
  const stream=response.body.getReader()
  const bytes=new Uint8Array(length)
  let n=0
  try {
    while(true){
      const {done,value}=await stream.read()
      if(done) break
      check(n+value.length<=length)
      bytes.set(value,n)
      n+=value.length
    }
  } finally {stream.cancel().catch(()=>{})}
  return bytes.subarray(0,n)
}

const hz=16000
const sample=t=>Math.round(t*hz)
function quietCut(samples,center){
  let best=Infinity,cut=center
  // Search for a quiet 100 ms gap close to the nominal chunk boundary.
  for(let i=center-hz;i<=center+hz;i+=320){
    if(i<800 || i+800>samples.length) continue
    let sum=0
    for(let k=i-800;k<i+800;k+=4) sum+=samples[k]**2
    const score=(sum+.0001)*(1+Math.abs(i-center)/hz)
    if(score<best) {best=score;cut=i}
  }
  return cut
}

export const step=8
export async function openTrack(video,signal){
  for(let n=0;n<20 && !(Number.isFinite(video.duration) && video.duration>0);n++){
    signal.throwIfAborted()
    await new Promise(resolve=>setTimeout(resolve,120))
  }
  if(video.mediaKeys) throw Error('受保护的音轨不支持预读')
  if(!Number.isFinite(video.duration) || video.duration<=0) throw Error('播放器还未加载好，请稍后重试')
  const sources=await candidates(location.href,performance.getEntriesByType('resource'),signal)
  if(sources.reason) throw Error(sources.reason)
  const track=new MediaTrack(sources,video.duration,signal)
  await track.next()
  return track
}

export async function openEpisode(href,item,signal){
  const track=new MediaTrack(episodeSources(href,item.cid,signal),item.duration,signal)
  await track.next()
  return track
}

async function readIndex(url,signal){
  let header=await read(url,0,16384,signal,2200)
  let index=parseIndex(header)
  if(index.need){
    header=await read(url,0,Math.min(524288,index.need+262144),signal)
    index=parseIndex(header)
  }
  check(index.parts?.length)
  return index
}

// Each CDN/quality can have different byte offsets. Re-read its own SIDX and
// keep the same media-time cuts. Concurrent jobs share a single failover.
class MediaTrack {
  constructor(sources,duration,signal){
    this.sources=sources
    this.queue=sources.urls.slice(0,3)
    this.attempted=new Set()
    this.videoDuration=duration
    this.signal=signal
    this.cuts=new Map([[0,0]])
    this.context=new OfflineAudioContext(1,1,hz)
  }
  async next(){
    let reason='没有找到可用的 AAC 音轨，请刷新视频页后重试'
    while(this.attempted.size<8){
      this.signal.throwIfAborted()
      if(!this.queue.length){
        if(this.queried) break
        this.queried=true
        try {this.queue=await this.sources.alternatives()}
        catch {
          this.signal.throwIfAborted()
          throw Error('无法读取分集播放信息，请检查网络后重试')
        }
        if(!this.queue.length) break
      }
      const url=this.queue.shift()
      if(this.attempted.has(url)) continue
      this.attempted.add(url)
      let index
      try {
        index=await readIndex(url,this.signal)
      } catch {
        this.signal.throwIfAborted()
        reason='音频分段读取失败，请刷新页面或检查网络'
        continue
      }
      if(Math.abs(index.duration-this.videoDuration)>=1.6 ||
         (this.duration && Math.abs(index.duration-this.duration)>.25)){
        reason='音轨时长与当前分集不符，请重新加载此分集'
        continue
      }
      this.duration??=index.duration
      this.asset??=assetOf(url) || this.sources.cid || ''
      this.source=new Track(url,index,this)
      return
    }
    throw Error(reason)
  }
  async clip(id,signal){
    for(;;){
      signal.throwIfAborted()
      const current=this.source
      try {return await current.clip(id,signal)}
      catch {
        signal.throwIfAborted()
        this.signal.throwIfAborted()
        if(current!==this.source) continue
        this.switching??=this.next().finally(()=>{this.switching=null})
        await this.switching
      }
    }
  }
}

class Track {
  constructor(url,index,owner){
    this.url=url
    this.signal=owner.signal
    this.index=index
    this.duration=owner.duration
    this.context=owner.context
    this.cache=new Map()
    this.cuts=owner.cuts
  }
  async decode(part){
    const {init}=this.index
    const data=await read(this.url,part.offset,part.length,this.signal)
    check(data.length===part.length)
    const bytes=new Uint8Array(init.length+data.length)
    bytes.set(init)
    bytes.set(data,init.length)
    const buffer=await this.context.decodeAudioData(bytes.buffer)
    this.signal.throwIfAborted()
    check(Math.abs(buffer.duration-(part.end-part.start))<.25)
    const mono=new Float32Array(buffer.length)
    for(let i=0;i<buffer.numberOfChannels;i++){
      const ch=buffer.getChannelData(i)
      for(let n=0;n<mono.length;n++) mono[n]+=ch[n]/buffer.numberOfChannels
    }
    return mono
  }
  fragment(part){
    if(!this.cache.has(part)){
      const promise=this.decode(part).catch(e=>{
        if(this.cache.get(part)===promise) this.cache.delete(part)
        throw e
      })
      this.cache.set(part,promise)
      if(this.cache.size>12) this.cache.delete(this.cache.keys().next().value)
    }
    return this.cache.get(part)
  }
  async clip(id,signal){
    const start=id*step,end=Math.min(start+step,this.duration)
    const left=Math.max(0,start-1.1),right=Math.min(end+1.1,this.duration)
    const origin=sample(left)
    const data=new Float32Array(sample(right)-origin)
    for(const part of this.index.parts){
      if(part.end<=left) continue
      if(part.start>=right) break
      signal.throwIfAborted()
      const source=await this.fragment(part)
      const pos=sample(part.start)-origin
      const limit=Math.min(sample(part.end)-sample(part.start),data.length-pos)
      data.set(source.subarray(Math.max(0,-pos),limit),Math.max(pos,0))
    }
    signal.throwIfAborted()
    const cutAt=t=>{
      if(!this.cuts.has(t)){
        const middle=sample(t)-origin
        const cut=t>=this.duration-1.2 ? middle : quietCut(data,middle)
        this.cuts.set(t,cut+origin)
      }
      return this.cuts.get(t)
    }
    const a=cutAt(start),b=cutAt(end)
    const samples=data.subarray(a-origin,b-origin)
    const frames=[]
    let voiced=0
    for(let i=0;i<samples.length;i+=320){
      const frame=new Float32Array(320)
      frame.set(samples.subarray(i,i+320))
      frames.push(frame)
      if(frame.some(x=>Math.abs(x)>.006)) voiced++
    }
    return {start:a/hz,end:b/hz,rate:1,duration:(b-a)/hz,frames:voiced>=5 ? frames:[]}
  }
}
