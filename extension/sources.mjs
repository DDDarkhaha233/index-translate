// Only use the public metadata for the current Bilibili video. Never persist
// signed CDN URLs or copy player query strings, cookies or account headers.
export function partFromUrl(href){
  const u=new URL(href)
  if(!['www.bilibili.com','bilibili.com'].includes(u.hostname) || u.protocol!=='https:') return null
  const match=u.pathname.match(/^\/video\/(BV[0-9A-Za-z]{10}|av\d+)\/?$/)
  const p=Number(u.searchParams.get('p') || 1)
  if(!match || !Number.isSafeInteger(p) || p<1) return null
  const key=match[1].startsWith('BV') ? {bvid:match[1]} : {aid:match[1].slice(2)}
  return {key,p}
}

function cdn(name){
  try{
    const u=new URL(name)
    if(u.protocol==='https:' && !u.port && !u.username && !u.password &&
      /\.(bilivideo\.com|bilivideo\.cn)$/.test(u.hostname) && /\.m4s$/i.test(u.pathname)) return u
  }catch{}
}

export function assetOf(url){
  return new URL(url).pathname.match(/\/(\d+(?:_\w+)?(?:-\d+)?)-302(?:16|32|80)(?:-\d+)?\.m4s$/i)?.[1] || ''
}

export function audioUrls(entries,cid){
  const urls=new Set()
  for(const {name} of [...entries].reverse()){
    const u=cdn(name)
    if(!u || !/[-_]302(?:16|32|80)(?:-\d+)?\.m4s$/i.test(u.pathname)) continue
    if(cid && assetOf(u.href).match(/^\d+/)?.[0]!==String(cid)) continue
    urls.add(u.href)
  }
  return [...urls]
}

export function sourcesFor(data,cid){
  if(data?.is_drm || !Array.isArray(data?.dash?.audio)) return []
  const urls=new Set()
  const audio=data.dash.audio.filter(a=>!a.drm && /^mp4a\./i.test(a.codecs || '') &&
    (a.mimeType || a.mime_type)==='audio/mp4').sort((a,b)=>a.bandwidth-b.bandwidth)
  for(const a of audio){
    const backups=a.backupUrl || a.backup_url || []
    for(const name of [a.baseUrl || a.base_url,...(Array.isArray(backups)?backups:[])]){
      const u=cdn(name)
      if(!u) continue
      const id=assetOf(u.href).match(/^\d+/)?.[0]
      if(id && id!==String(cid)) continue
      urls.add(u.href)
    }
  }
  return [...urls]
}

async function metadata(route,params,signal){
  const endpoint='https://api.bilibili.com/x/player/'+route+'?'+new URLSearchParams(params)
  const response=await fetch(endpoint,{credentials:'omit',redirect:'error',
    signal:AbortSignal.any([signal,AbortSignal.timeout(2800)])})
  if(!response.ok) throw Error('视频信息暂不可用')
  const result=await response.json()
  if(result.code!==0) throw Error('未取得公开播放信息')
  return result.data
}

export function partCid(list,p){
  const entry=Array.isArray(list) && list.find(item=>Number(item.page)===p)
  return entry && /^\d+$/.test(entry.cid) ? String(entry.cid) : null
}

// The resource timing buffer may be empty, full, or contain a previous episode.
// Confirm p against the part list; do not assume the default CID is this part.
export async function candidates(href,entries,signal){
  const part=partFromUrl(href)
  let cid=null
  if(part){
    try{
      const list=await metadata('pagelist',part.key,signal)
      cid=partCid(list,part.p)
      if(!cid && Array.isArray(list) && list.length) return {urls:[],reason:'未找到当前分集，请检查分集编号'}
    }catch{signal.throwIfAborted()}
  }
  const urls=audioUrls(entries,cid)
  if(part && !cid && part.p>1 && new Set(urls.map(assetOf)).size>1)
    return {urls:[],reason:'无法核对当前分集，请刷新视频页后重试'}
  async function alternatives(){
    if(!cid) return []
    const data=await metadata('playurl',{...part.key,cid,fnval:16,qn:32},signal)
    return sourcesFor(data,cid)
  }
  return {cid,urls,alternatives}
}
