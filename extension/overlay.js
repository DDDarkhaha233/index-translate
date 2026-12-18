(()=>{
  if(globalThis.__tingyi) return
  globalThis.__tingyi=true
  let controller=new AbortController()
  let ahead,preview,switching=false,whole,jobId,trackError
  let cache,cachedRow,replayTimer,localTrack
  let host,root,video,cfg,timer,hide,cleanup,running=false,latest=0,history=new Map(),path
  const findVideo=()=>[...document.querySelectorAll('video,bwp-video')]
    .filter(v=>typeof v.currentTime==='number')
    .sort((a,b)=>b.clientWidth*b.clientHeight-a.clientWidth*a.clientHeight || Number(a.paused)-Number(b.paused))[0]
  const pageKey=()=>{
    const q=new URL(location.href).searchParams
    return [location.pathname,q.get('p')||'1',q.get('bvid'),q.get('aid')].join(':')
  }
  function metadata(){
    return {...timing(),duration:video.duration,track:ahead?.track.asset,sync:!!ahead,trackError}
  }
  function restore(saved){
    cache={scope:saved.scope,error:saved.error,restored:saved.blocks.length,written:new Set(),rows:[]}
    for(const {id,rows,engine} of saved.blocks){
      if(!rows.length) continue
      history.set(typeof id==='number' ? 'ahead-'+id : id,{rows,engine})
      if(!ahead) cache.rows.push(...rows)
    }
    cache.rows.sort((a,b)=>a.start-b.start)
  }
  function persist(id,rows,engine,start,end) {
    if(!cache?.scope || !running || pageKey()!==path) return false
    const current=cache
    return chrome.runtime.sendMessage({to:'worker',op:'cacheWrite',scope:current.scope,
      block:{id,rows,engine,start,end}}).then(result=>{
        if(result?.saved) current.written.add(id)
        else if(result?.error) current.error=true
        return !!result?.saved
      }).catch(()=>{current.error=true;return false})
  }
  function replay(){
    if(running && localTrack){
      const rows=video.seeking || video.ended || pageKey()!==path ? [] : localTrack(video.currentTime)
      if(preview && rows.length===preview.rows.length && rows.every((r,i)=>r===preview.rows[i])) return
      preview={rows,engine:'本地 SRT'}
      if(rows.length) draw(rows)
      else root.replaceChildren()
      return
    }
    if(!running || ahead || !cache?.rows.length) return
    const t=video.currentTime
    const row=!video.seeking && !video.ended ? cache.rows.find(r=>r.start<=t && t<r.end) : null
    if(cachedRow===row) return
    cachedRow=row
    clearTimeout(hide)
    if(row) {
      preview={rows:[row],engine:'本地字幕'}
      draw([row])
    } else root.replaceChildren()
  }
  function timing(reset=false) {
    return {time:video.currentTime||0,rate:video.playbackRate||1,paused:video.paused || video.seeking || video.ended,reset}
  }
  function sync(reset=false) {
    if(!running || ahead || switching || localTrack) return
    if(reset) {
      controller.abort()
      controller=new AbortController()
      latest=0
      root.replaceChildren()
    }
    const current=controller
    chrome.runtime.sendMessage({to:'audio',op:'timing',timing:timing(reset)}).catch(()=>{
      if(current===controller && running) end('音频连接已断开，请重新开启听译')
    })
  }
  function mount() {
    const full=document.fullscreenElement
    const parent=full && full.contains(video) ? full : document.documentElement
    if(host.parentNode!==parent) parent.append(host)
    const r=video.getBoundingClientRect()
    host.style.display=(r.width>100 && r.height>70 && r.bottom>0 && r.top<innerHeight) ? 'block':'none'
    host.style.width=r.width+'px'
    host.style.left=r.left+'px'
    host.style.top=(r.bottom-Math.max(36,r.height*cfg.bottom/100))+'px'
    host.style.fontSize=Math.min(cfg.size*(full || r.width>1450 ? 1.28 : 1),Math.max(14,r.width/24))+'px'
  }
  function attach(v) {
    cleanup?.abort()
    cleanup=new AbortController()
    video=v
    for(const type of ['play','playing','pause','ended','seeking','seeked','ratechange']){
      video.addEventListener(type,()=>{
        if(!running) return
        if(ahead) ahead.tick(type)
        else {sync(type==='seeking' || type==='ratechange');replay()}
      },{signal:cleanup.signal})
    }
    for(const type of ['resize','scroll','fullscreenchange']) {
      window.addEventListener(type,mount,{capture:true,passive:true,signal:cleanup.signal})
    }
    mount()
  }
  function notice(text,ms=3600) {
    clearTimeout(hide)
    root.replaceChildren()
    if(!text) return
    const node=document.createElement('span')
    node.textContent=text
    node.style.cssText='font:500 14px/1.5 "Microsoft YaHei",sans-serif;padding:6px 14px;color:white;background:#10191ee6;border-radius:16px'
    root.append(node)
    if(ms) hide=setTimeout(()=>root.replaceChildren(),ms)
  }
  async function prepare(){
    trackError=''
    if((!jobId && cfg.timing==='live') || location.hostname==='live.bilibili.com') return
    const token=jobId
    try {
      const module=await import(chrome.runtime.getURL('ahead.mjs'))
      ahead=await module.prepare({
        video,cfg,api:globalThis.tingyiAPI,
        whole:!!token,
        report:progress=>{
          if(!running || token!==jobId) return
          whole=progress
          chrome.runtime.sendMessage({to:'worker',op:'wholeProgress',token,progress}).catch(()=>{})
        },
        message:text=>notice(text,0),
        store:(id,rows,engine,start,end)=>{
          const written=persist(id,rows,engine,start,end)
          if(!token) {
            if(rows.length) history.set('ahead-'+id,{rows,engine})
            return written
          }
          return Promise.resolve(written).then(ok=>{
            if(ok && rows.length && jobId===token){
              history.set('ahead-'+id,{rows,engine})
              preview={rows:[rows.at(-1)],engine}
            }
            return ok
          })
        },
        render:(row,engine)=>{
          clearTimeout(hide)
          if(row) {
            preview={rows:[row],engine}
            draw([row])
          } else root.replaceChildren()
        },
        fallback
      })
    } catch(e) {
      ahead=null
      trackError=/^[\u4e00-\u9fff A-Za-z，]+$/.test(e.message) ? e.message : '预读初始化失败，请重新加载扩展和视频页'
    }
  }
  function fallback(){
    if(!ahead || switching) return
    switching=true
    const previous=ahead
    ahead=null
    previous.stop()
    notice('预读中断，正在切换实时采集…')
    chrome.runtime.sendMessage({to:'worker',op:'fallback',cfg,timing:metadata()})
      .catch(()=>end('请重新开启听译'))
  }
  function draw(rows){
    root.replaceChildren()
    const box=document.createElement('div')
    box.style.cssText='display:inline-block;max-width:92%;padding:.28em .65em;background:#090e16d9;border-radius:.36em;text-shadow:0 1px 3px black;overflow-wrap:anywhere;text-wrap:balance'
    function line(text,small){
      const node=document.createElement('div')
      node.style.cssText=small?'font-size:.77em;color:#dbe6ef;font-weight:500;margin-top:.1em':'color:white'
      if(localTrack) node.style.whiteSpace='pre-line'
      node.textContent=text
      box.append(node)
    }
    function caption(source,target){
      if(cfg.mode!=='source' && target) line(target,false)
      if(!target || cfg.mode==='source' || (cfg.mode==='both' && target!==source)) line(source,!!target && cfg.mode==='both')
    }
    if(localTrack) for(const row of rows) caption(row.source,row.target)
    else caption(rows.map(r=>r.source).join(' '),rows.map(r=>r.target).join(' '))
    root.append(box)
  }
  function end(reason){
    running=false
    ahead?.stop(pageKey()===path)
    if(jobId && ahead) whole=ahead.status().whole
    jobId=null
    ahead=null
    switching=false
    controller.abort()
    clearInterval(timer)
    clearInterval(replayTimer)
    if(localTrack) {localTrack=null;preview=null}
    cachedRow=null
    clearTimeout(hide)
    cleanup?.abort()
    if(!host) return
    const old=host
    if(reason) {
      notice(reason)
      setTimeout(()=>old.remove(),3600)
    } else old.remove()
    host=null
  }
  function tick(){
    if(pageKey()!==path || !chrome.runtime?.id) {
      end('已切换视频，听译已停止')
      if(chrome.runtime?.id) chrome.runtime.sendMessage({to:'worker',op:'stop'}).catch(()=>{})
      return
    }
    if(!jobId && (!video.isConnected || (video.paused && !video.clientWidth))) {
      const next=findVideo()
      if(next && next!==video) {
        attach(next)
        if(ahead) fallback()
        else sync(true)
      }
    }
    mount()
    sync()
  }
  chrome.runtime.onMessage.addListener((m,sender,reply)=>{
    if(m.op==='queueInit'){
      end()
      const player=findVideo()
      if(!player){reply({});return}
      cfg=m.cfg
      path=pageKey()
      history=new Map()
      whole=cache=preview=null
      latest=0
      const token=jobId=m.jobId
      const call=(item,track,block)=>chrome.runtime.sendMessage({
        to:'worker',op:'queueCache',token,p:item.p,duration:track.duration,track:track.asset,block
      })
      import(chrome.runtime.getURL('queue.mjs')).then(({EpisodeQueue})=>{
        if(token!==jobId || pageKey()!==path){reply({});return}
        ahead=new EpisodeQueue({
          href:location.href,items:m.items,cfg,api:globalThis.tingyiAPI,
          load:call,
          store:async(item,track,block)=>{
            if(!running || jobId!==token || pageKey()!==path) return false
            return !!(await call(item,track,block).catch(()=>null))?.saved
          },
          report:progress=>{
            if(!running || token!==jobId) return
            whole=progress
            chrome.runtime.sendMessage({to:'worker',op:'wholeProgress',token,progress}).catch(()=>{
              if(token===jobId) end()
            })
          }
        })
        player.pause()
        reply({ok:true})
      }).catch(()=>reply({}))
      return true
    }
    if(m.op==='queueRun' && ahead?.run){
      running=true
      timer=setInterval(()=>{
        if(pageKey()===path && chrome.runtime?.id) return
        end()
        if(chrome.runtime?.id) chrome.runtime.sendMessage({to:'worker',op:'stop'}).catch(()=>{})
      },600)
      ahead.run()
      reply({ok:true})
      return
    }
    if(m.op==='init') {
      end()
      const v=findVideo()
      if(!v){reply(null);return}
      cfg=m.cfg
      jobId=m.jobId
      whole=null
      path=pageKey()
      latest=0
      preview=null
      host=document.createElement('div')
      host.id='tingyi-overlay'
      host.style.cssText='all:initial;position:fixed;z-index:2147483647;transform:translateY(-100%);pointer-events:none;text-align:center;font:600 23px/1.4 "Microsoft YaHei",sans-serif'
      root=host.attachShadow({mode:'open'})
      attach(v)
      notice('正在连接听译…')
      if(m.imported) reply(metadata())
      else prepare().then(()=>reply(metadata()))
      return true
    }
    if(m.op==='progress'){
      reply(localTrack && running ? {sync:true,progress:'本地 SRT'} : ahead?.status() || {})
      return
    }
    if(m.op==='request' && running) {
      const api=globalThis.tingyiAPI
      const task=m.audio
        ? api.recognize(new Blob([Uint8Array.from(atob(m.audio),c=>c.charCodeAt(0))],{type:'audio/wav'}),cfg,controller.signal)
        : api.translate(m.text,cfg,controller.signal,m.langs)
      task.then(value=>reply({value}),e=>reply({error:e.name==='TimeoutError'?'等待服务超时':e.message,status:e.status}))
      return true
    }
    if(m.op==='cacheCleared' && !running) whole=null
    if(m.op==='history') {
      if(pageKey()!==path){reply({});return}
      if(localTrack){reply({imported:true,last:preview});return}
      const entries=[...history.values()]
      const local=cache && {restored:cache.restored,written:cache.written.size,error:cache.error,enabled:!!cache.scope}
      const variant=cfg && ['v1',cfg.src,cfg.target,cfg.model].join(':')
      reply({count:entries.length,local,whole,variant,last:ahead || cachedRow ? preview : history.get(latest)||preview||entries.at(-1),rows:m.all ? entries.flatMap(e=>e.rows) : undefined})
      return
    }
    if(m.op==='end') end(m.reason)
    if(m.op==='ready' && host) {
      if(!switching) history=new Map()
      if(m.imported){
        cache=null
        import(chrome.runtime.getURL('cues.mjs')).then(({subtitleAt})=>{
          if(!host || pageKey()!==path){reply({});return}
          localTrack=subtitleAt(m.imported)
          running=true
          notice('')
          timer=setInterval(tick,550)
          replayTimer=setInterval(replay,60)
          replay()
          reply({loaded:true})
        }).catch(()=>reply({}))
        return true
      }
      restore(m.cache)
      switching=false
      controller=new AbortController()
      running=true
      clearInterval(timer)
      timer=setInterval(tick,550)
      if(ahead){
        notice('')
        ahead.start(m.cache.blocks)
        if(jobId) notice('整片翻译已开始 · 可切换标签页，请保留此页',2800)
      } else {
        sync()
        notice(m.fallback?(trackError||'音轨读取中断')+'，已切换实时采集':'听译已开启 · 请播放有声视频')
        if(cache.rows.length){
          replayTimer=setInterval(replay,75)
          replay()
        }
      }
    }
    if(running && m.op==='notice') notice(m.text)
    if(running && m.op==='caption') {
      const {id,rows,engine}=m
      history.set(id,{rows,engine})
      persist('capture-'+Math.round(m.start*1000),rows,engine,m.start,m.end)
      if(!cachedRow && id>=latest) {
        if(id!==latest || root.childNodes.length) draw(rows)
        if(id!==latest){
          latest=id
          clearTimeout(hide)
          hide=setTimeout(()=>root.replaceChildren(),Math.min(8500,Math.max(3500,(rows.at(-1).end-rows[0].start)*1200+1600)))
        }
      }
    }
    if(running && m.op==='style') {
      Object.assign(cfg,m.style)
      if(!host) {reply({});return}
      mount()
      if(localTrack && preview?.rows.length) draw(preview.rows)
      else if(ahead?.showing) draw([ahead.showing])
      else if(cachedRow) draw([cachedRow])
      else if(history.has(latest) && root.childNodes.length) draw(history.get(latest).rows)
    }
    reply({})
  })
})()
