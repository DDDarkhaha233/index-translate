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
