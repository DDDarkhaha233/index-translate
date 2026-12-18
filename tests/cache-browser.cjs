// Two separate Chromium processes, one temporary profile. Count real API calls
// in the extension's isolated world, including attempts which failed to connect.
const {chromium}=require('playwright')
const {resolve,join}=require('node:path')
const fs=require('node:fs')
const os=require('node:os')
const assert=require('node:assert/strict')
const ext=resolve('extension')
const profile=fs.mkdtempSync(join(os.tmpdir(),'tingyi-test-'))
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const capture=process.argv.includes('--capture')
async function visit(replay){
  const ctx=await chromium.launchPersistentContext(profile,{
    channel:'chromium',headless:true,args:['--enable-unsafe-extension-debugging',
      '--autoplay-policy=no-user-gesture-required','--disable-extensions-except='+ext,'--load-extension='+ext],
    ignoreDefaultArgs:['--mute-audio']
  })
  try {
    const page=ctx.pages()[0]
    const url=capture?'https://www.bilibili.com/video/BVtest/':'https://www.bilibili.com/video/BV1or4y1c7m8/'
    if(capture){
      const wav=fs.readFileSync('.work/sample.wav').toString('base64')
      await page.route('https://www.bilibili.com/video/BVtest/**',r=>r.fulfill({contentType:'text/html',body:
        '<video style="width:800px;height:500px" src="data:audio/wav;base64,'+wav+'"></video>'}))
    }
    await page.goto(url+(replay?'?p=1&spm_id_from=testing':''),{waitUntil:'domcontentloaded'})
    await page.waitForFunction(()=>{
      const v=document.querySelector('video')
      return v && Number.isFinite(v.duration) && v.duration>0 && v.readyState>=2
    })
    await page.evaluate(test=>{
      const video=document.querySelector('video')
      video.pause()
      video.currentTime=test ? 0:9
    },capture)
    await page.waitForFunction(()=>!document.querySelector('video').seeking)
    const browser=await ctx.browser().newBrowserCDPSession()
    const {targetInfos}=await browser.send('Target.getTargets',{filter:[{type:'tab'}]})
    const tab=targetInfos.find(t=>t.url.startsWith(url))
    const {extensions}=await browser.send('Extensions.getExtensions')
    const id=extensions.find(e=>e.name.includes('听译')).id
    await browser.send('Extensions.triggerAction',{id,targetId:tab.targetId})
    const sw=ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker',{timeout:7000})
    await sleep(300)
    const popup=await ctx.newPage()
    await popup.goto('chrome-extension://'+id+'/popup.html')
    await page.bringToFront()
    await popup.reload()
    await popup.waitForFunction(()=>!document.getElementById('toggle').disabled)
    const tabId=await sw.evaluate(async()=> (await chrome.tabs.query({active:true}))[0].id)
    await sw.evaluate(tabId=>chrome.scripting.executeScript({target:{tabId},func:()=>{
      const original=globalThis.fetch
      globalThis.modelCalls={asr:0,text:0}
      globalThis.fetch=(url,...args)=>{
        const u=new URL(url,location.href)
        if(u.hostname==='index-translate.bilibili.com'){
          if(u.pathname.endsWith('/s2tt')) modelCalls.asr++
          if(u.pathname.endsWith('/completions')) modelCalls.text++
        }
        return original(url,...args)
      }
    }}),tabId)
    const calls=()=>sw.evaluate(async tabId=>(await chrome.scripting.executeScript({target:{tabId},func:()=>globalThis.modelCalls}))[0].result,tabId)
    const history=()=>sw.evaluate(tabId=>chrome.tabs.sendMessage(tabId,{op:'history',all:true}),tabId)
    const state=()=>popup.evaluate(()=>chrome.runtime.sendMessage({to:'worker',op:'state'}))
    const toggle=()=>popup.locator('#toggle').evaluate(b=>b.click())
    await toggle()
    await popup.waitForFunction(()=>document.body.classList.contains('live'),null,{timeout:12000})
    if(capture) await page.evaluate(()=>document.querySelector('video').play())
    let seen=false
    for(let n=0;n<80;n++){
      await sleep(400)
      const s=await state()
      const h=await history()
      const [visible,ended]=await page.evaluate(()=>[document.querySelector('#tingyi-overlay')?.shadowRoot.textContent,document.querySelector('video').ended])
      if(!capture) assert.ok(s.sync,'Expected regular DASH playback')
      if(h.rows.some(row=>visible?.includes(row.source) && visible.includes(row.target))) seen=true
      if(seen && !s.busy && (!capture || ended) && (replay?h.local.restored:h.local.written)) break
    }
    const h=await history()
    const result=await calls()
    console.log({replay,seen,cache:h.local,rows:h.rows.length,calls:result})
    assert.ok(seen && h.local.enabled && !h.local.error)
    if(replay) {
      assert.ok(h.local.restored>=2)
      assert.deepEqual(result,{asr:0,text:0})
      await sleep(1100)
      if(!capture) await popup.locator('body').screenshot({path:'.work/cache-popup.png'})
      await toggle()
      await popup.waitForFunction(()=>!document.body.classList.contains('live'))
      await popup.locator('#library').evaluate(e=>e.open=true)
      await sleep(450)
      if(!capture) await popup.locator('body').screenshot({path:'.work/cache-menu.png'})
      for(let i=0;i<2;i++) await popup.locator('#forget').evaluate(b=>b.click())
      await sleep(400)
      const info=await popup.evaluate(tabId=>chrome.runtime.sendMessage({to:'worker',op:'cacheInfo',tabId}),tabId)
      assert.equal(info.here,0)
      assert.equal(info.total,0)
    } else {
      assert.ok(result.asr>0 && result.text>0)
      assert.ok(h.local.written>=2)
    }
    return h.rows.sort((a,b)=>a.start-b.start)
  } finally {await ctx.close()}
}
async function test(){
  const first=await visit(false)
  const second=await visit(true)
  assert.deepEqual(second,first)
  console.log('Identical timestamps, originals and translations after browser restart. Clear verified.')
}
test().catch(err=>{console.error(err);process.exitCode=1})
