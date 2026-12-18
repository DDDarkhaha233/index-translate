import {seriesOf,seriesBlocks,importSeries,videoId} from './cache.mjs'
import {groupParts,srtEntry,readParts} from './parts.mjs'
import {zipParts,subtitleFiles} from './archive.mjs'

const $=id=>document.getElementById(id)

export function setupTransfer({tab,video,cfg,send,onReturn}){
  const series=seriesOf(video)
  let list=[],existing,importing=false,changed=false,busy=false
  const selected=()=>list.filter(part=>part.box.checked)
  function note(text,warn=false){
    $('partMessage').textContent=text
    $('partMessage').classList.toggle('warn',warn)
  }
  async function task(fn){
    if(busy) return
    busy=true
    $('transfer').setAttribute('aria-busy','true')
    try {await fn()}
    catch(e){note(e.message || '无法处理字幕，请重新打开面板。',true)}
    finally {busy=false;$('transfer').removeAttribute('aria-busy')}
  }
  async function checkPage(writing=false){
    if(!series || tab.incognito) throw Error('请在普通窗口打开带 BV 号或 av 号的分集视频。')
    const current=await chrome.tabs.get(tab.id)
    if(seriesOf(videoId(current.url))!==series) throw Error('视频已切换，请重新打开听译。')
    if(writing){
      if(!cfg.cache) throw Error('请先开启「自动保存并复用字幕」。')
      if((await send('state')).doc) throw Error('请先停止正在运行的听译或字幕显示，再批量导入。')
    }
  }
  function update(){
    const parts=selected(),count=parts.length
    const all=$('allParts')
    all.disabled=!list.length
    all.checked=count>0 && count===list.length
    all.indeterminate=count>0 && count<list.length
    $('partCount').textContent='已选 '+count+' / '+list.length+' 集'
    const button=$('processParts')
    button.disabled=!count
    if(importing){
      const conflicts=parts.filter(p=>p.replace).length
      button.textContent=conflicts?'确认替换 '+conflicts+' 集并导入':'确认导入 '+count+' 集'
      note(conflicts?'将替换勾选分集的已有 SRT，在线听译缓存会保留。':'确认后按分集号保存到本机。',!!conflicts)
    } else {
      button.textContent='批量导出 ZIP'
      const partial=parts.filter(p=>p.choice.status==='部分缓存' || p.choice.status==='实时采集').length
      note(partial?partial+' 集来自部分缓存或实时采集，可能缺少字幕。':
        list.length?'每集一个 SRT 文件，可直接在另一台设备导入 ZIP。':'可在这里导入另一台设备导出的字幕包。',!!partial)
    }
  }
  function row(part){
    const line=document.createElement('div')
    line.className='part'
    const label=document.createElement('label')
    const box=part.box=document.createElement('input')
    box.type='checkbox'
    box.checked=!part.replace
    box.onchange=update
    const text=document.createElement('span')
    const title=document.createElement('b')
    title.textContent='P'+String(part.number).padStart(2,'0')+(part.video===video?' · 当前':'')
    const status=document.createElement('small')
    text.append(title,status)
    label.append(box,text)
    line.append(label)
    const detail=document.createElement('span')
    if(importing){
      status.textContent=part.rows.length+' 条字幕'
      detail.textContent=part.replace?'已有本地 SRT':'新增'
      detail.classList.toggle('warn',part.replace)
      line.append(detail)
    } else {
      function choose(choice){
        part.choice=choice
        status.textContent=choice.rows.length+' 条 · '+choice.status
        status.classList.toggle('warn',['实时采集','部分缓存'].includes(choice.status))
      }
      choose(part.choices[0])
      if(part.choices.length===1){
        detail.textContent=part.choice.label
        line.append(detail)
      } else {
        const menu=document.createElement('select')
        menu.setAttribute('aria-label','P'+part.number+' 字幕来源')
        for(const c of part.choices) menu.add(new Option(c.label+(c.status==='实时采集'?' · 实时':'')))
        menu.onchange=()=>{choose(part.choices[menu.selectedIndex]);update()}
        line.append(menu)
      }
    }
    return line
  }
  function render(parts,incoming){
    list=parts
    importing=incoming
    $('partTitle').textContent=incoming?'核对导入的分集':list.length?'导出本机字幕':'暂无已缓存的字幕'
    $('partNote').textContent=incoming?'按集号导入。选中已有字幕的分集将替换本地缓存。':
      list.length?'只列出有字幕的分集，每集可选一个字幕来源。':'先翻译或导入各集字幕，再到这里批量导出。'
    $('format').hidden=incoming
    $('incoming').hidden=!incoming
    $('partList').replaceChildren(...list.map(row))
    $('partList').scrollTop=0
    $('chooseParts').textContent=incoming?'取消导入':'导入 ZIP / SRT'
    update()
  }
  async function load(){
    await checkPage()
    const blocks=await seriesBlocks(series)
    existing=new Set(blocks.filter(b=>b.id==='srt').map(b=>b.video))
    render(groupParts(series,blocks,cfg),false)
  }
  $('parts').onclick=()=>task(async()=>{
    $('home').hidden=true
    $('transfer').hidden=false
    $('series').textContent=series || ''
    $('partMode').value='both'
    $('chooseParts').disabled=!series || tab.incognito
    render([],false)
    note('正在读取本地缓存…')
    await load()
  })
  $('back').onclick=()=>task(async()=>{
    $('transfer').hidden=true
    $('home').hidden=false
    $('partList').replaceChildren()
    list=[]
    await onReturn(changed)
    changed=false
  })
  $('allParts').onchange=()=>{
    for(const part of list) part.box.checked=$('allParts').checked
    update()
  }
  $('chooseParts').onclick=()=>{
    if(importing) task(load)
    else $('partFiles').click()
  }
  $('partFiles').onchange=()=>{
    const files=Array.from($('partFiles').files)
    $('partFiles').value=''
    if(files.length) task(async()=>{
      await checkPage(true)
      note('正在检查文件…')
      render(await readParts(series,await subtitleFiles(files),existing),true)
    })
  }
  $('processParts').onclick=()=>task(async()=>{
    const parts=selected()
    if(!parts.length) return
    await checkPage(importing)
    if(importing){
      try {await importSeries(series,parts)}
      catch {throw Error('导入失败，原有字幕已保留。请检查可用空间并重新打开面板。')}
      changed=true
      await load()
      note('已导入 '+parts.length+' 集。打开对应分集，点「显示本地字幕」即可。')
    } else {
      const mode=$('partMode').value
      const blob=zipParts(parts.map(p=>srtEntry(p.video,p.choice.rows,mode)))
      const link=document.createElement('a')
      link.href=URL.createObjectURL(blob)
      link.download='听译-'+series+'-'+parts.length+'集.zip'
      link.click()
      setTimeout(()=>URL.revokeObjectURL(link.href),5000)
      note('已打包 '+parts.length+' 集字幕，请查看浏览器下载记录。')
    }
  })
}
