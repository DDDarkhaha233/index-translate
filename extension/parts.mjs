import {seriesOf,compatible,validBlock,variantKey} from './cache.mjs'
import {langs,srt} from './common.mjs'
import {parseSrt,readSrt} from './srt.mjs'

export function partName(video){
  const series=seriesOf(video)
  if(!series) throw Error('视频编号无效。')
  return series+'-P'+video.split('/p')[1].padStart(3,'0')+'.srt'
}

function generated(group,preferred){
  const latest=group.reduce((a,b)=>a.updated>b.updated?a:b)
  const blocks=group.filter(b=>compatible(b,latest))
  const rows=blocks.flatMap(b=>b.rows)
  if(!rows.length) return null
  const [,src,target,model]=latest.variant.split(':')
  const isCapture=typeof latest.id==='string'
  const full=!isCapture && blocks.length===Math.ceil(latest.duration/8) &&
    blocks.every((b,i)=>b.id===i) && Math.abs(blocks.at(-1).end-latest.duration)<1.5
  const label=(langs[src] || '自动')+'→'+langs[target]+' · '+model.replace('-A3B','')
  const status=isCapture?'实时采集':full?'整片缓存':'部分缓存'
  const score=(full?4:0)+(preferred===latest.variant?2:0)+(isCapture?0:1)
  return {rows,label,status,score}
}

// One selectable source per part. Never splice different languages, timelines
// or recording modes together. IndexedDB returns numeric slots in key order.
export function groupParts(series,blocks,cfg){
  const parts=new Map()
  for(const block of blocks){
    const {video,variant,id}=block
    if(!series || seriesOf(video)!==series) continue
    const number=Number(video.split('/p')[1])
    if(!parts.has(number)) parts.set(number,{number,video,choices:[],groups:new Map()})
    const part=parts.get(number)
    if(variant==='srt:v1' && id==='srt' && block.rows?.length){
      part.choices.push({rows:block.rows,label:'本地 SRT',status:'已导入',score:10})
    } else if(/^v1:(auto|zh|en):(zh|en|ja|ko|es|pt|ar):[\w-]+$/.test(variant) && validBlock(block)){
      const key=variant+':'+typeof id
      if(!part.groups.has(key)) part.groups.set(key,[])
      part.groups.get(key).push(block)
    }
  }
  const list=[]
  for(const {number,video,choices,groups} of parts.values()){
    for(const group of groups.values()){
      const choice=generated(group,variantKey(cfg))
      if(choice) choices.push(choice)
    }
    if(choices.length) list.push({number,video,choices:choices.sort((a,b)=>b.score-a.score)})
  }
  return list.sort((a,b)=>a.number-b.number)
}

export function srtEntry(video,rows,mode){
  const name=partName(video)
  const content='\ufeff'+srt([...rows],mode)
  const bytes=new TextEncoder().encode(content)
  if(bytes.length>5*1024*1024 || rows.length>30000)
    throw Error(name+' 超过单集导入上限，请用单集导出保存。')
  return {name,bytes}
}

export async function readParts(series,files,existing){
  const seen=new Set()
  const parts=[]
  for(const file of files){
    const match=/^((?:BV[\w-]+|av\d+))-P(\d+)\.srt$/i.exec(file.name)
    if(!match) throw Error('请选择听译分集导出的文件，普通字幕请用「导入 SRT」。')
    if(match[1]!==series) throw Error('字幕的视频编号与当前视频不符，请打开对应视频。')
    const number=Number(match[2]),video=series+'/p'+number
    if(!Number.isSafeInteger(number) || number<1) throw Error('无效的分集编号。')
    if(seen.has(number)) throw Error('P'+number+' 有重复文件，请每集只选一个。')
    seen.add(number)
    try {
      const rows=parseSrt(await readSrt(file))
      parts.push({video,number,rows,replace:existing.has(video)})
    } catch(e) {throw Error('P'+number+' · '+e.message)}
  }
  return parts.sort((a,b)=>a.number-b.number)
}
