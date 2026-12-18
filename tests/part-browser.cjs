// Real Bilibili p=4, separate profile. Exercise metadata fallback with no
// resource timings and a simulated mid-stream CDN error in the isolated world.
const {chromium}=require('playwright')
const {resolve}=require('node:path')
const assert=require('node:assert/strict')
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const ext=resolve('extension')
const url='https://www.bilibili.com/video/BV1kT4y1w7sF/?p=4'
async function main(){
  const ctx=await chromium.launchPersistentContext('',{
    channel:'chromium',headless:true,args:['--enable-unsafe-extension-debugging',
      '--autoplay-policy=no-user-gesture-required','--disable-extensions-except='+ext,'--load-extension='+ext]
  })
  try {
    const page=ctx.pages()[0]
    const sw=ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker',{timeout:7000})
    const id=new URL(sw.url()).host
    await page.goto(url,{waitUntil:'domcontentloaded'})
    await page.waitForFunction(()=>document.querySelector('video')?.readyState>=2)
    await page.evaluate(()=>document.querySelector('video').pause())
    console.log(await page.title())
    const browser=await ctx.browser().newBrowserCDPSession()
    const {targetInfos}=await browser.send('Target.getTargets',{filter:[{type:'tab'}]})
    const tab=targetInfos.find(t=>t.url.startsWith(url.split('?')[0]))
    await browser.send('Extensions.triggerAction',{id,targetId:tab.targetId})
    const tabId=await sw.evaluate(async()=> (await chrome.tabs.query({active:true}))[0].id)
    const probe=await sw.evaluate(async tabId=>{
      const [result]=await chrome.scripting.executeScript({target:{tabId},func:async()=>{
        const dash=await import(chrome.runtime.getURL('dash.mjs'))
        const v=document.querySelector('video')
        const life=new AbortController()
        const log={catalog:0,playurl:0,failures:0,decoded:[]}
        const fetchReal=globalThis.fetch
        let blocked
        globalThis.fetch=async(url,options)=>{
          const u=new URL(url)
          if(u.pathname==='/x/player/pagelist') log.catalog++
          if(u.pathname==='/x/player/playurl'){
            log.playurl++
            log.cid=u.searchParams.get('cid')
          }
          if(u.pathname.endsWith('.m4s') && options.headers.Range.startsWith('bytes=0-')===false && !blocked){
            blocked=url
            log.failures++
            throw Error('simulated CDN outage')
          }
          return fetchReal(url,options)
        }
        // Only affect the extension's test instance, not Bilibili playback.
        const entries=performance.getEntriesByType.bind(performance)
        performance.getEntriesByType=type=>type==='resource'?[]:entries(type)
        try{
          const track=await dash.openTrack(v,life.signal)
          log.asset=track.asset
          log.duration=track.duration
          for(const n of [0,65,130]){
            const clip=await track.clip(n,life.signal)
            log.decoded.push([n,clip.start,clip.end,clip.frames.length])
          }
        }catch(e){log.error=e.message}
        finally {life.abort();globalThis.fetch=fetchReal}
        return log
      }})
      return result.result
    },tabId)
    console.log(probe)
    assert.equal(probe.cid,'284273962')
    assert.equal(probe.failures,1)
    assert.equal(probe.decoded.length,3)
    assert.ok(probe.decoded.every(([,a,b,n])=>b>a && n>0))
    if(!process.argv.includes('--online'))return
    const popup=await ctx.newPage()
    await popup.goto('chrome-extension://'+id+'/popup.html')
    await page.bringToFront()
    await popup.reload()
    await popup.waitForFunction(()=>!document.querySelector('#whole').disabled)
    await popup.locator('#src').selectOption('zh')
    await popup.locator('#whole').evaluate(b=>b.click())
    const history=()=>sw.evaluate(tabId=>chrome.tabs.sendMessage(tabId,{op:'history',all:true}),tabId)
    await popup.waitForFunction(()=>document.body.classList.contains('live'),null,{timeout:18000})
    let h
    for(let i=0;i<30;i++){
      await wait(850)
      h=await history()
      if(h.whole?.done>=2 && h.rows.length) break
    }
    console.log('whole',h.whole,'cues',h.rows.length)
    assert.equal(h.whole.total,131)
    assert.ok(h.rows.some(r=>/[一-龥]/.test(r.source) && /[a-zA-Z]/.test(r.target)))
    await popup.locator('#toggle').evaluate(b=>b.click())
    await popup.waitForFunction(()=>!document.body.classList.contains('live'))
    await page.evaluate(t=>document.querySelector('video').currentTime=t,h.rows[0].start+.05)
    await popup.locator('#toggle').evaluate(b=>b.click())
    await popup.waitForFunction(()=>document.body.classList.contains('live'),null,{timeout:18000})
    const status=await popup.evaluate(()=>chrome.runtime.sendMessage({to:'worker',op:'state'}))
    const replay=await history()
    console.log('sync',status.sync,'cache',replay.local)
    assert.ok(status.sync && replay.local.restored>=2)
    await page.waitForFunction(text=>document.querySelector('#tingyi-overlay')?.shadowRoot.textContent.includes(text),h.rows[0].source,{timeout:5000})
    await popup.evaluate(()=>chrome.runtime.sendMessage({to:'worker',op:'stop'}))
  } finally {await ctx.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
