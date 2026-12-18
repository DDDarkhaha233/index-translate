const limit=5*1024*1024
export async function readSrt(file){
  if(!/\.srt$/i.test(file.name)) throw Error('请选择 .srt 字幕文件。')
  if(file.size>limit) throw Error('字幕文件不能超过 5 MB。')
  const bytes=new Uint8Array(await file.arrayBuffer())
  const encoding=bytes[0]===255 && bytes[1]===254?'utf-16le':
    bytes[0]===254 && bytes[1]===255?'utf-16be':'utf-8'
  try {return new TextDecoder(encoding,{fatal:true}).decode(bytes)}
  catch {
    try {return new TextDecoder('gb18030',{fatal:true}).decode(bytes)}
    catch {throw Error('无法读取字幕编码，请另存为 UTF-8 后重试。')}
  }
}

function seconds(value){
  const match=/^(\d{1,4}):([0-5]\d):([0-5]\d)(?:[,.](\d{1,3}))?$/.exec(value)
  if(!match) return NaN
  const [,h,m,s,ms='']=match
  return (+h*3600000 + +m*60000 + +s*1000 + Number(ms.padEnd(3,'0')))/1000
}

// Parse the entire file before replacing a saved track. Keep all text as data.
export function parseSrt(text){
  if(typeof text!=='string' || text.length>limit || text.includes('\0')) throw Error('请使用 5 MB 以内的 SRT 文本文件。')
  const lines=text.replace(/\r\n?/g,'\n').split('\n').map(s=>s.trim())
  const rows=[]
  for(let i=0;i<lines.length;){
    if(!lines[i]) {i++;continue}
    if(/^\d+$/.test(lines[i])) i++
    const range=/^(\S+)\s*-->\s*(\S+)(?:\s+.*)?$/.exec(lines[i] || '')
    const start=seconds(range?.[1]),end=seconds(range?.[2])
    if(!(end>start)) throw Error('第 '+(i+1)+' 行时间码无效，请检查 SRT 文件。')
    const body=[]
    for(i++;i<lines.length && lines[i];i++){
      if(lines[i].includes('-->') && /^\d+:\d\d:/.test(lines[i])) throw Error('第 '+(i+1)+' 行前缺少空行。')
      if(lines[i].length>8192) throw Error('第 '+(i+1)+' 行超过 8192 个字符。')
      const line=lines[i].replace(/<\/?(?:i|b|u|font)(?:\s+[^<>]*)?>/gi,'').trim()
      if(line) body.push(line)
    }
    if(!body.length) throw Error('第 '+(rows.length+1)+' 条字幕没有文字。')
    if(rows.length>=30000 || body.join('\n').length>8192) throw Error('最多支持 3 万条字幕，每条不超过 8192 个字符。')
    // 听译 exports translation first. Single-line captions work in all display modes.
    rows.push({start,end,target:body[0],source:body.length===1?body[0]:body.slice(1).join('\n')})
  }
  if(!rows.length) throw Error('文件里没有可用的 SRT 字幕。')
  return rows.sort((a,b)=>a.start-b.start)
}
