export const langs = {zh:'中文', en:'英语', ja:'日语', ko:'韩语', es:'西班牙语', pt:'葡萄牙语', ar:'阿拉伯语'}
export const defaults = {src:'auto', target:'zh', model:'35B-A3B', mode:'both', size:23, bottom:13, timing:'sync',cache:true}
export function supported(url) {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && (
      ['www.bilibili.com','bilibili.com'].includes(u.hostname) && /^\/(video|bangumi\/play|cheese\/play|list|medialist)\//.test(u.pathname)
      || u.hostname === 'live.bilibili.com' && /^\/\d+/.test(u.pathname))
  } catch { return false }
}
export function srt(rows,mode) {
  function stamp(t) {
    const v = Math.max(0, Math.round(t * 1000))
    return [Math.floor(v/3600000),Math.floor(v/60000)%60,Math.floor(v/1000)%60]
      .map(x=>String(x).padStart(2,'0')).join(':')+','+String(v%1000).padStart(3,'0')
  }
  const result = []
  for (const row of rows.sort((a,b)=>a.start-b.start)) {
    const lines = mode === 'source' ? [row.source] : mode === 'target' ? [row.target || row.source] : [row.target,row.source]
    result.push([result.length+1,stamp(row.start)+' --> '+stamp(row.end),...new Set(lines.filter(Boolean))].join('\r\n'))
  }
  return result.join('\r\n\r\n')+'\r\n'
}
