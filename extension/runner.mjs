// This offscreen document also hosts tab capture. The queue never touches that
// stream, the user's player, or a tab. Only the service worker can start a job.
import {EpisodeQueue} from './queue.mjs'
import {episodeList} from './sources.mjs'
import {openEpisode} from './dash.mjs'
import {episodeBlocks,episodeCache,loadBlocks,writeBlock,variantKey} from './cache.mjs'

let current
const storageError=()=>Object.assign(Error('本地缓存异常'),{storage:true})
const retry=()=>Object.assign(Error('等待网络恢复'),{retry:true})

function start(job){
  if(current?.id===job.id) return
  current?.queue.stop()
  const {id,series,cfg,episodes}=job
  const href='https://www.bilibili.com/video/'+series+'/'
  const video=item=>series+'/p'+item.p
  const scope=(item,track)=>({video:video(item),variant:variantKey(cfg),duration:track.duration,track:track.asset})
  let catalog
  const queue=new EpisodeQueue({
    items:episodes,cfg,href,api:globalThis.tingyiAPI,
    async check(item,signal){
      const data=await episodeBlocks(video(item)).catch(()=>{throw storageError()})
      const [status]=episodeCache([item],series,cfg,data)
      if(status.local || status.complete) return true
      if(!catalog) catalog=await episodeList(href,signal).catch(()=>{throw retry()})
      // Re-check CID after a restart. A re-ordered list must not attach captions
      // from the former episode to the video now occupying its position.
      if(!catalog.some(e=>e.p===item.p && e.cid===item.cid)) throw Error('分集已变化')
      return false
    },
    async open(url,item,signal){
      try {return await openEpisode(url,item,signal)}
      catch(e){if(!navigator.onLine) throw retry();throw e}
    },
    async load(item,track){
      if(/^\d+/.exec(track.asset)?.[0]!==item.cid) throw Error('音轨与分集不符')
      const blocks=await loadBlocks(scope(item,track)).catch(()=>{throw storageError()})
      return {blocks:blocks.filter(b=>typeof b.id==='number')}
    },
    async store(item,track,block){
      if(current?.queue!==queue) return false
      return writeBlock(scope(item,track),block,true).catch(()=>false)
    },
    report(whole){
      if(current?.queue!==queue) return
      chrome.runtime.sendMessage({to:'worker',op:'queueProgress',id,whole}).catch(()=>{})
    }
  })
  current={id,queue}
  queue.run().finally(()=>{if(current?.queue===queue) current=null})
}

chrome.runtime.onMessage.addListener((m,sender,reply)=>{
  if(m.to!=='runner' || sender.id!==chrome.runtime.id || sender.url!==chrome.runtime.getURL('worker.js')) return
  if(m.op==='run') start(m.job)
  if(m.op==='cancel' && current?.id===m.id){
    current.queue.stop()
    current=null
  }
  reply({id:current?.id || null})
})
