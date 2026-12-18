const {chromium}=require('playwright')
const {resolve,join,dirname,basename}=require('node:path')
const os=require('node:os')
const fs=require('node:fs')
const assert=require('node:assert/strict')
const root=resolve(os.tmpdir()),folder=fs.mkdtempSync(join(root,'tingyi-background-'))
const profile=join(folder,'profile'),ext=join(folder,'extension')
const url='https://www.bilibili.com/video/BV1kT4y1w7sF/?p=4'
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const online=process.argv.includes('--online')
async function launch(dir=profile){
  const ctx=await chromium.launchPersistentContext(dir,{channel:'chromium',headless:true,args:['--enable-unsafe-extension-debugging','--autoplay-policy=no-user-gesture-required','--disable-extensions-except='+ext,'--load-extension='+ext]})
  ctx.setDefaultTimeout(18000)
  const sw=ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker')
  const id=new URL(sw.url()).host
  const cdp=await ctx.browser().newBrowserCDPSession()
  const page=ctx.pages()[0]
  const popup=async (video=page)=>{
    if(video){
      const {targetInfos}=await cdp.send('Target.getTargets',{filter:[{type:'tab'}]})
      const tab=targetInfos.find(t=>t.url.startsWith(url.split('?')[0]))
      await cdp.send('Extensions.triggerAction',{id,targetId:tab.targetId})
    }
    const p=await ctx.newPage()
    p.on('pageerror',e=>console.log('UI ERROR',e.message))
    await p.goto('chrome-extension://'+id+'/popup.html')
    if(video) await video.bringToFront()
    await p.reload()
    await p.waitForFunction(()=>document.getElementById('status').textContent!=='连接中')
    return p
  }
  const job=()=>sw.evaluate(async()=> (await chrome.storage.local.get('batchJob')).batchJob)
  const inspect=async predicate=>{
    for(let n=0;n<60;n++){
      const s=await job()
      if(predicate(s?.whole)) return s.whole
      if(n%8===0) console.log('state:',s?.whole?.stage,s?.whole?.current,s?.whole?.segments,s?.whole?.warning,s?.whole?.results)
      await wait(850)
    }
    throw Error('job did not reach expected state')
  }
  return {ctx,sw,page,popup,job,inspect}
}
const click=(p,selector)=>p.locator(selector).evaluate(b=>b.click())
async function live(){
  let b=await launch()
  try{
    await b.page.goto(url,{waitUntil:'domcontentloaded',timeout:30000})
    await b.page.waitForFunction(()=>document.querySelector('video')?.readyState>=2)
    await b.page.evaluate(()=>document.querySelector('video').pause())
    let p=await b.popup()
    await p.selectOption('#src','zh')
    await click(p,'#queue')
    await click(p,'#episodeList input[value="3"]')
    await click(p,'#runQueue')
    await p.waitForFunction(()=>document.querySelector('#runQueue.stop') || document.querySelector('#queueMessage.warn'))
    console.log('after start',await p.locator('#queueMessage').textContent())
    const q=await b.inspect(q=>q?.segments>=1)
    console.log('first saved',q.segments)
    await click(p,'#queueBack')
    await click(p,'#toggle')
    await p.waitForFunction(()=>document.body.classList.contains('live'))
    const s=await p.evaluate(()=>chrome.runtime.sendMessage({to:'worker',op:'state'}))
    console.log('independent playback',!!s.doc,s.sync)
    assert.ok(s.doc && s.sync)
    await p.close()
    await b.ctx.newPage()
    await b.page.close()
    await b.inspect(a=>a?.segments>q.segments)
    const before=await b.job()
    console.log('after close',before.whole.segments)
    await b.ctx.close()
    b=await launch()
    const after=await b.inspect(q=>q?.segments>before.whole.segments)
    console.log('auto resumed without video page',after.segments)
    p=await b.popup(false)
    await click(p,'#queue')
    await p.waitForFunction(()=>document.querySelector('#runQueue.stop'))
    await click(p,'#runQueue')
    await b.inspect(q=>q?.stage==='stopped')
    const count=await p.evaluate(async()=>{
      const {cachedCues}=await import('./cache.mjs')
      const {defaults}=await import('./common.mjs')
      return (await cachedCues('BV1kT4y1w7sF/p3',await chrome.storage.local.get(defaults))).length
    })
    console.log('P3 cached rows',count)
    assert.ok(count>0)
    await b.ctx.close()
    b=await launch()
    await wait(1000)
    assert.equal((await b.job()).whole.stage,'stopped')
    assert.equal(await b.sw.evaluate(async()=> (await chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT']})).length),0)
    console.log('Stopped queue stayed stopped after restart')
  }finally {await b.ctx.close()}
}
async function offline(){
  const html=join(ext,'audio.html')
  fs.copyFileSync(resolve('tests/queue-fixture.js'),join(ext,'fixture.js'))
  fs.writeFileSync(html,fs.readFileSync(html,'utf8').replace('<script src="api.js">','<script src="fixture.js"></script><script src="api.js">'))
  let b=await launch()
  try{
    await b.ctx.route(/^https?:/,route=>{
      const u=new URL(route.request().url())
      if(u.href.startsWith(url.split('?')[0])) return route.fulfill({contentType:'text/html',body:'<video width="800" height="480"></video>'})
      if(u.pathname.endsWith('/pagelist')){
        const names=['课程导读','采样与重建','离散时间信号','信号与系统','离散傅里叶变换','滤波器设计','课程总结']
        const data=names.map((part,i)=>({part,page:i+1,cid:2001+i,duration:i===2?16:8}))
        return route.fulfill({json:{code:0,data},headers:{'Access-Control-Allow-Origin':'*'}})
      }
      return route.abort()
    })
    await b.page.goto(url)
    // A real, advancing media clock with locally generated silent samples.
    await b.page.evaluate(async()=>{
      const data=new Uint8Array(44+60*8000).fill(128)
      const view=new DataView(data.buffer)
      const tag=(i,t)=>data.set(new TextEncoder().encode(t),i)
      tag(0,'RIFF');view.setUint32(4,data.length-8,true);tag(8,'WAVEfmt ')
      view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true)
      view.setUint32(24,8000,true);view.setUint32(28,8000,true);view.setUint16(32,1,true)
      view.setUint16(34,8,true);tag(36,'data');view.setUint32(40,data.length-44,true)
      const v=document.querySelector('video')
      v.src=URL.createObjectURL(new Blob([data],{type:'audio/wav'}))
      await v.play()
    })
    let p=await b.popup()
    const cmd=selector=>click(p,selector)
    const state=()=>p.evaluate(()=>chrome.runtime.sendMessage({to:'worker',op:'state'}))
    const pageReady=()=>p.waitForFunction(()=>document.querySelectorAll('#episodeList input').length===7)
    await p.evaluate(async()=>{
      const {writeBlock,saveImported,variantKey}=await import('./cache.mjs')
      const {defaults}=await import('./common.mjs')
      const rows=[{start:1,end:2,source:'Saved',target:'已保存'}]
      await saveImported('BV1kT4y1w7sF/p2',rows)
      for(const n of [1,3]) await writeBlock({video:'BV1kT4y1w7sF/p'+n,variant:variantKey(defaults),track:(2000+n)+'-1',duration:n===3?16:8},
        {id:0,start:0,end:8,engine:'Index-Translate',rows})
    })
    await p.selectOption('#timing','live')
    await cmd('#toggle')
    await p.waitForFunction(()=>document.body.classList.contains('live'))
    assert.ok((await state()).doc,'capture should run')
    await cmd('#queue')
    await pageReady()
    assert.equal(await p.locator('#episodeList input:disabled').count(),2)
    await cmd('#allEpisodes')
    await cmd('#episodeList input[value="6"]')
    await cmd('#episodeList input[value="7"]')
    await p.locator('body').screenshot({path:'.work/queue-list.png'})
    await cmd('#runQueue')
    await p.waitForFunction(()=>document.querySelector('#runQueue.stop') || document.querySelector('#queueMessage.warn'))
    if(!await p.locator('#runQueue.stop').count()) throw Error(await p.locator('#queueMessage').textContent())
    await p.waitForFunction(()=>document.getElementById('queueNote').textContent.includes('本集'))
    await p.locator('body').screenshot({path:'.work/queue-active.png'})
    assert.ok((await state()).doc)
    assert.equal(await b.page.evaluate(()=>document.querySelector('video').paused),false)
    await cmd('#queueBack')
    await p.waitForFunction(()=>document.getElementById('queue').textContent.includes('后台'))
    await p.locator('body').screenshot({path:'.work/queue-home.png'})
    await cmd('#toggle')
    await p.waitForFunction(()=>!document.body.classList.contains('live'))
    assert.equal((await b.job()).whole.stage,'running')
    await b.page.evaluate(()=>history.pushState({},'','?p=6'))
    await p.close()
    await b.ctx.newPage()
    await b.page.close()
    p=await b.popup(false)
    await p.evaluate(()=>localStorage.setItem('proceed','yes'))
    const q=await b.inspect(s=>s?.stage==='partial')
    assert.deepEqual(q.results.map(r=>r.state),['complete','failed','complete'])
    const log=()=>p.evaluate(()=>JSON.parse(localStorage.getItem('log')))
    assert.deepEqual(await log(),{opened:[3,4,5],requests:[3,5]})
    const cached=n=>p.evaluate(async n=>{
      const {cachedCues}=await import('./cache.mjs')
      const {defaults}=await import('./common.mjs')
      return (await cachedCues('BV1kT4y1w7sF/p'+n,defaults)).map(r=>r.source)
    },n)
    assert.deepEqual(await cached(3),['Saved','Lesson 3'])
    assert.deepEqual(await cached(4),[])
    assert.deepEqual(await cached(5),['Lesson 5'])
    const tab=await b.ctx.newPage()
    await tab.goto(url)
    await p.close()
    p=await b.popup(tab)
    await cmd('#queue')
    await pageReady()
    assert.equal(await p.locator('#episodeList input:disabled').count(),4)
    for(const n of [4,6,7]) await cmd('#episodeList input[value="'+n+'"]')
    await cmd('#runQueue')
    await p.waitForFunction(()=>document.querySelector('#runQueue.stop'))
    const before=await b.inspect(s=>s?.current===7 && s?.done===1)
    await b.ctx.close()
    b=await launch()
    const after=await b.inspect(s=>s?.stage==='complete')
    assert.equal(after.done,2)
    assert.equal(before.done,1)
    p=await b.popup(false)
    assert.equal((await log()).requests.filter(n=>n===6).length,1)
    assert.deepEqual(await cached(7),['Lesson 7'])
    assert.equal(await b.sw.evaluate(async()=> (await chrome.declarativeNetRequest.getSessionRules()).length),0)
    assert.equal(await b.sw.evaluate(async()=> (await chrome.alarms.getAll()).length),0)
    const cleared=await p.evaluate(async()=>{
      const [tab]=await chrome.tabs.query({active:true,currentWindow:true})
      return chrome.runtime.sendMessage({to:'worker',op:'cacheClear',which:'all',cfg:{},tabId:tab.id})
    })
    assert.equal(cleared.total,0)
    assert.equal(await b.job(),undefined)
    console.log('Offline: foreground capture, independent stop, navigation, closing, failed part, restart, cache isolation and rule cleanup OK')
  } finally {await b.ctx.close()}
}
async function noPermission(){
  // Simulate a site permission revoked while Chrome was closed. This check
  // uses the untouched extension and a separate browser profile.
  const dir=join(folder,'no-permission')
  let b=await launch(dir)
  try {
    const granted=await b.sw.evaluate(()=>chrome.permissions.contains({origins:chrome.runtime.getManifest().optional_host_permissions}))
    assert.equal(granted,false)
    await b.sw.evaluate(()=>chrome.storage.local.set({batchJob:{
      id:'test',series:'BVmock',episodes:[{p:1,cid:'123',duration:8}],cfg:{},
      whole:{stage:'running',percent:0,results:[]}
    }}))
    await b.ctx.close()
    b=await launch(dir)
    const state=await b.inspect(s=>s?.stage==='stopped')
    assert.match(state.warning,/权限/)
    assert.equal(await b.sw.evaluate(async()=> (await chrome.declarativeNetRequest.getSessionRules()).length),0)
    assert.equal(await b.sw.evaluate(async()=> (await chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT']})).length),0)
    console.log('Missing permissions prevented automatic processing')
  }finally{await b.ctx.close()}
}
async function main(){
  fs.mkdirSync('.work',{recursive:true})
  try {
    fs.cpSync(resolve(process.env.TINGYI_EXTENSION||'extension'),ext,{recursive:true})
    if(!online) await noPermission()
    // Headless Chrome has no confirmation UI for optional origins. Grant the
    // same four origins at install time only in this isolated test copy.
    const m=JSON.parse(fs.readFileSync(join(ext,'manifest.json')))
    m.host_permissions=m.optional_host_permissions
    fs.writeFileSync(join(ext,'manifest.json'),JSON.stringify(m))
    if(online) await live()
    else await offline()
  }finally{
    if(dirname(folder)===root && basename(folder).startsWith('tingyi-background-'))
      fs.rmSync(folder,{recursive:true,force:true,maxRetries:4})
  }
}
main().catch(e=>{console.error(e);process.exitCode=1})
