export function cues(clip,echo,translation) {
  const {start,rate,duration}=clip
  const source=echo.zh?.trim() || echo.segs?.map(s=>s.zh).join('\n').trim() || ''
  if(!source) return []
  const segs=(echo.segs || []).filter(s=>s.zh?.trim() && s.st>=0 && s.et>s.st && s.st<duration)
  const lines=translation?.split(/\n+/)
  if(segs.length && (!lines || lines.length===segs.length)) {
    return segs.map((s,i)=>({
      start:start+rate*s.st, end:start+rate*Math.min(duration,s.et),
      source:s.zh.trim(),target:lines?.[i] || s.tgt || ''
    }))
  }
  return [{start,end:start+rate*duration,source,target:translation || echo.text || ''}]
}

// Sorted SRT cues may overlap. Prefix maxima bound the backwards search after a seek.
export function subtitleAt(rows){
  const ends=[]
  for(const row of rows) ends.push(Math.max(ends.at(-1) || 0,row.end))
  return time=>{
    let lo=0,hi=rows.length
    while(lo<hi){
      const mid=(lo+hi)>>>1
      if(rows[mid].start<=time) lo=mid+1
      else hi=mid
    }
    const active=[]
    for(let i=lo-1;i>=0 && ends[i]>time;i--) if(rows[i].end>time) active.push(rows[i])
    return active.reverse()
  }
}
