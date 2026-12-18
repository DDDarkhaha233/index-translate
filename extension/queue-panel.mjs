import {seriesOf,variantKey} from './cache.mjs'
import {langs} from './common.mjs'

const $=id=>document.getElementById(id)
export function queueNote(q){
  const failed=q.results.filter(r=>r.state==='failed')
  const fields=['已缓存 '+(q.done-q.failed)+' 集']
  if(q.stage==='running') fields.push(q.segmentTotal?'本集 '+q.segments+' / '+q.segmentTotal+' 段':'正在读取音轨')
  if(failed.length) fields.push('未完成 '+failed.slice(0,4).map(r=>'P'+r.p).join('、')+(failed.length>4?' 等':''))
  if(q.echoOnly) fields.push('Echo 初译 '+q.echoOnly+' 段')
  return fields.join(' · ')
}

export function setupQueue({tab,video,cfg,send,history,onReturn}){
  const series=seriesOf(video)
  const all=$('allEpisodes'),run=$('runQueue'),panel=$('episodes')
  let items=[],busy=false,running=false,timer
  const chosen=()=>items.filter(i=>!i.box.disabled && i.box.checked)
  function message(text,warn=false){
    $('queueMessage').textContent=text
    $('queueMessage').classList.toggle('warn',warn)
  }
  function update(){
    const available=items.filter(i=>!i.box.disabled).length
    const count=chosen().length
    all.disabled=!available
    all.checked=!!count && count===available
    all.indeterminate=count>0 && count<available
    run.disabled=!count
    run.textContent=count?'开始翻译 '+count+' 集':'开始批量翻译'
    $('queueCount').textContent='已选 '+count+' / '+available+' 集 · 跳过 '+(items.length-available)+' 集'
  }
  function row(item){
    const label=document.createElement('label')
    const box=item.box=document.createElement('input')
    box.type='checkbox'
    box.value=item.p
    box.onchange=update
    const title=document.createElement('span')
    title.title=title.textContent=item.title || '第 '+item.p+' 集'
    const p=document.createElement('b')
    p.textContent='P'+String(item.p).padStart(2,'0')
    const status=item.status=document.createElement('small')
    label.append(box,p,title,status)
    return label
  }
  function showRunning(q,entries){
    if(!running){
      running=true
      const old=new Map(items.map(i=>[i.p,i.title]))
      items=entries.map(e=>({...e,title:old.get(e.p)}))
      $('episodeList').replaceChildren(...items.map(row))
    }
    const results=new Map(q.results.map(r=>[r.p,r]))
    for(const {p,box,status} of items){
      box.disabled=box.checked=true
      const result=results.get(p)
      status.textContent=result ? (result.state==='failed'?result.reason:'已缓存') :
        p===q.current ? (q.segmentTotal?q.segments+' / '+q.segmentTotal+' 段':'读取音轨') : '等待中'
      status.className=result?.state==='failed'?'problem':result?'done':''
    }
    all.checked=true
    all.disabled=true
    all.indeterminate=false
    $('queueCount').textContent='已处理 '+q.done+' / '+q.total+' 集 · '+q.percent+'%'
    $('queueNote').textContent=queueNote(q)
    message(q.warning || '可关闭弹窗，请保留原视频页，避免刷新或切集。',!!q.warning)
    run.classList.add('stop')
    run.textContent='停止分集翻译并保留进度'
    run.disabled=false
    timer=setTimeout(()=>task(load),1000)
  }
  async function load(){
    const s=await send('state')
    if(s.whole?.queue && s.tabId===tab.id && s.series===series){
      showRunning(s.whole,s.episodes)
      return
    }
    running=false
    run.classList.remove('stop')
    run.disabled=all.disabled=true
    run.textContent='开始批量翻译'
    if(s.doc) throw Error('请先返回主面板，停止当前任务。')
    if(!series || tab.incognito) throw Error('请在普通窗口打开多分集视频。')
    const [result,h]=await Promise.all([send('episodeList',{tabId:tab.id,series,cfg}),history(false)])
    if(result.error) throw Error(result.error)
    const last=h?.variant===variantKey(cfg) && h.whole?.queue ? h.whole:null
    const results=new Map(last?.results.map(r=>[r.p,r]) || [])
    const previous=new Set(last?.selected || [])
    items=result.items
    $('episodeList').replaceChildren(...items.map(row))
    for(const item of items){
      const {p,box,status,complete,local,saved}=item
      const failed=results.get(p)?.state==='failed'
      box.disabled=local || complete
      box.checked=!box.disabled && previous.has(p)
      status.className=box.disabled?'done':failed?'problem':''
      status.textContent=local?'本地 SRT':complete?'已完成':failed?results.get(p).reason:
        saved?'已存 '+saved+' 段':'待翻译'
    }
    $('queueNote').textContent=last ? queueNote(last) : '跳过完整缓存和本地 SRT，部分缓存只补缺失片段。'
    update()
    message(last?.warning || (items.every(i=>i.box.disabled)?'当前设置下所有分集都已有字幕。':
      '按集号依次处理。未缓存的音频将发送至 B 站模型。启动后请保留原视频页。'),!!last?.warning)
  }
  async function task(fn){
    if(busy || panel.hidden) return
    busy=true
    clearTimeout(timer)
    run.disabled=true
    try {await fn()}
    catch(e){message(e.message || '任务失败，请重新打开面板。',true)}
    finally {busy=false}
  }
  $('queue').onclick=()=>{
    $('home').hidden=true
    panel.hidden=false
    $('queueSeries').textContent=series || ''
    $('queueConfig').textContent=(langs[cfg.src] || '自动 · 中英')+' → '+langs[cfg.target]+' · '+(cfg.model==='echo'?'Echo 直译':cfg.model)
    $('queueNote').textContent='正在核对分集与本地字幕…'
    $('queueCount').textContent=''
    message('')
    items=[]
    running=false
    $('episodeList').replaceChildren()
    task(load)
  }
  $('queueBack').onclick=()=>{
    clearTimeout(timer)
    panel.hidden=true
    $('home').hidden=false
    onReturn()
  }
  all.onchange=()=>{
    for(const i of items) if(!i.box.disabled) i.box.checked=all.checked
    update()
  }
  run.onclick=()=>task(async()=>{
    if(running){
      await send('stop',{tabId:tab.id})
    } else {
      const selection=chosen().map(({p,cid})=>({p,cid}))
      message('正在核对缓存并启动…')
      const result=await send('queueStart',{tabId:tab.id,cfg,series,selection})
      if(result.error){update();throw Error(result.error)}
    }
    await load()
  })
}
