import {supported} from './common.mjs'

// Only store IDs and caption text. Tracking parameters, CDN URLs, cookies and
// titles never become part of the persistent key.
export function videoId(url){
  if(!supported(url)) return null
  const {hostname,pathname,searchParams:q}=new URL(url)
  if(hostname==='live.bilibili.com') return null
  const ep=pathname.match(/^\/(bangumi|cheese)\/play\/(ep\d+)(?:\/|$)/)
  if(ep) return ep[1]+'/'+ep[2]
  const video=pathname.match(/^\/video\/((?:BV[\w-]+|av\d+))(?:\/|$)/)?.[1]
  const bvid=video || q.get('bvid') || (q.get('aid') && 'av'+q.get('aid'))
  if(!/^(BV[\w-]+|av\d+)$/.test(bvid)) return null
  const part=Number(q.get('p') || 1)
  return Number.isSafeInteger(part) && part>0 ? bvid+'/p'+part : null
}

export function scopeFor(tab,cfg,timing){
  if(tab.incognito || cfg.cache===false || !Number.isFinite(timing.duration) || timing.duration<=0) return null
  const video=videoId(tab.url)
  if(!video) return null
  const variant=variantKey(cfg)
  return {video,variant,duration:timing.duration,track:timing.track || ''}
}
export function variantKey(cfg){
  return ['v1',cfg.src,cfg.target,cfg.model].join(':')
}
export function compatible(item,scope){
  if(Math.abs(item.duration-scope.duration)>1.5 || (item.track && scope.track && item.track!==scope.track)) return false
  return validBlock(item)
}
export function validBlock({id,start,end,rows,engine}){
  if(!Number.isFinite(start) || start<0 || !Number.isFinite(end) || end<=start || end-start>40) return false
  if(typeof id==='number'){
    if(!Number.isInteger(id) || id<0 || Math.abs(id*8-start)>1.01 || end>(id+1)*8+1.01) return false
  } else if(typeof id!=='string' || !/^capture-\d+$/.test(id)) return false
  if(!Array.isArray(rows) || rows.length>300 || !['','Index-Echo','Index-Translate'].includes(engine)) return false
  return rows.every(r=>typeof r.source==='string' && r.source.trim() && typeof r.target==='string' && r.target.trim()
    && r.source.length<8192 && r.target.length<8192 && Number.isFinite(r.start) && Number.isFinite(r.end)
    && r.start>=start-.01 && r.end<=end+.01 && r.end>r.start)
}

let connection
function open(){
  if(!connection) connection=new Promise((resolve,reject)=>{
    const request=indexedDB.open('tingyi-subtitles',1)
    request.onupgradeneeded=()=>request.result.createObjectStore('blocks',{keyPath:['video','variant','id']})
    request.onsuccess=()=>{
      const db=request.result
      db.onversionchange=()=>{db.close();connection=null}
      db.onclose=()=>{connection=null}
      resolve(db)
    }
    request.onerror=()=>{connection=null;reject(request.error)}
  })
  return connection
}
async function access(mode,operation){
  const db=await open()
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('blocks',mode)
    const request=operation(tx.objectStore('blocks'))
    tx.oncomplete=()=>resolve(request.result)
    tx.onabort=()=>reject(tx.error || Error('字幕缓存事务失败'))
  })
}
const prefix=(...keys)=>IDBKeyRange.bound(keys,[...keys,[]],false,true)
// One atomic record per episode. The separate variant cannot satisfy ASR coverage.
const importedVariant='srt:v1'
export async function readImported(video){
  const record=await access('readonly',s=>s.get([video,importedVariant,'srt']))
  return record?.rows || []
}
export function saveImported(video,rows){
  return access('readwrite',s=>s.put({video,variant:importedVariant,id:'srt',rows}))
}
export function eraseImported(video){
  return access('readwrite',s=>s.delete([video,importedVariant,'srt']))
}
export function seriesOf(video){
  const match=/^((?:BV[\w-]+|av\d+))\/p([1-9]\d*)$/.exec(video)
  return match && Number.isSafeInteger(+match[2]) ? match[1] : null
}

// The first IDB key is the complete video ID. Restrict the scan to one exact
// BV/av prefix, including the slash so similar video IDs can never be mixed.
export async function seriesBlocks(series){
  if(!series || seriesOf(series+'/p1')!==series) throw Error('请打开普通 BV 或 av 视频。')
  const range=IDBKeyRange.bound([series+'/p'],[series+'/q'],false,true)
  const blocks=await access('readonly',s=>s.getAll(range))
  return blocks.filter(b=>seriesOf(b.video)===series)
}

// Match a single translation variant and the episode CID, including silent slots.
// Capture chunks do not prove full coverage of an episode.
export function episodeCache(items,series,cfg,blocks){
  const variant=variantKey(cfg),byVideo=new Map()
  for(const b of blocks){
    if(b.variant!==variant && b.variant!==importedVariant) continue
    if(!byVideo.has(b.video)) byVideo.set(b.video,[])
    byVideo.get(b.video).push(b)
  }
  return items.map(item=>{
    const data=byVideo.get(series+'/p'+item.p) || []
    const local=data.some(b=>b.variant===importedVariant && b.rows?.length)
    const slots=data.filter(b=>b.variant===variant && typeof b.id==='number' && validBlock(b) &&
      Math.abs(b.duration-item.duration)<1.6 && (!b.track || /^\d+/.exec(b.track)?.[0]===item.cid))
    const latest=slots.reduce((a,b)=>!a || a.updated<b.updated ? b:a,null)
    const saved=slots.filter(b=>compatible(b,latest)).sort((a,b)=>a.id-b.id)
    const end=saved.at(-1)?.end || 0
    const complete=!!saved.length && saved.every((b,i)=>b.id===i) &&
      Math.abs(latest.duration-end)<1.5 && saved.length===Math.ceil(latest.duration/8)
    return {...item,local,complete,saved:saved.length}
  })
}

// One transaction, including replacement. A new conflict aborts the whole batch.
export async function importSeries(series,parts){
  if(!series || !parts.length || parts.some(p=>seriesOf(p.video)!==series || !p.rows.length))
    throw Error('请核对视频编号和分集。')
  await access('readwrite',store=>{
    let request
    for(const {video,rows,replace} of parts){
      const item={video,rows,variant:importedVariant,id:'srt'}
      request=replace ? store.put(item) : store.add(item)
    }
    return request
  })
}
export async function loadBlocks(scope){
  const data=await access('readonly',s=>s.getAll(prefix(scope.video,scope.variant)))
  return data.filter(item=>compatible(item,scope)).map(({id,start,end,rows,engine})=>({id,start,end,rows,engine}))
}
// A closed/reloaded page has no in-memory history. Let the user export the
// latest compatible set of DASH cues without fetching any media or calling ASR.
export async function cachedCues(video,cfg){
  const blocks=await access('readonly',s=>s.getAll(prefix(video,variantKey(cfg))))
  const slots=blocks.filter(b=>typeof b.id==='number' && validBlock(b))
  if(!slots.length) return []
  const latest=slots.reduce((a,b)=>(a.updated||0)>(b.updated||0)?a:b)
  return slots.filter(b=>compatible(b,latest)).flatMap(b=>b.rows)
}
export async function writeBlock(scope,block,keepExisting=false){
  const {id,start,end,rows,engine}=block
  if(!validBlock(block)) return false
  const {video,variant,duration,track}=scope
  const item={video,variant,duration,track,id,start,end,engine,updated:Date.now(),
    rows:rows.map(({start,end,source,target})=>({start,end,source,target}))}
  await access('readwrite',s=>{
    if(!keepExisting) return s.put(item)
    // A live translation may have committed the same slot while ASR was running.
    const existing=s.get([video,variant,id])
    existing.onsuccess=()=>{if(!existing.result || !compatible(existing.result,scope)) s.put(item)}
    return existing
  })
  return true
}
export function episodeBlocks(video){
  return access('readonly',s=>s.getAll(prefix(video)))
}
export async function counts(video){
  const [here,total]=await Promise.all([
    video ? access('readonly',s=>s.count(prefix(video))) : 0,
    access('readonly',s=>s.count())
  ])
  return {here,total}
}
export function erase(video){
  return access('readwrite',s=>video ? s.delete(prefix(video)) : s.clear())
}

// Timeline used when the player only supports tab capture. Bridge tiny timing
// gaps between independent capture chunks without swallowing unprocessed speech.
export function coverage(blocks){
  const ranges=[]
  for(const {start,end} of [...blocks].sort((a,b)=>a.start-b.start)){
    const prev=ranges.at(-1)
    if(prev && start<=prev[1]+.35) prev[1]=Math.max(prev[1],end)
    else ranges.push([start,end])
  }
  return ranges
}
