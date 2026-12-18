// Online smoke test with a short public lesson, in an independent Chrome profile.
const {chromium}=require('playwright')
const {resolve}=require('node:path')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const ext=resolve('extension')
async function main(){
  const ctx=await chromium.launchPersistentContext('',{
    channel:'chromium',headless:true,
    ignoreDefaultArgs:['--disable-background-timer-throttling','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding'],
    args:['--enable-unsafe-extension-debugging',
      '--autoplay-policy=no-user-gesture-required','--disable-extensions-except='+ext,'--load-extension='+ext]
  })
  try {
    fs.mkdirSync('.work',{recursive:true})
    const page=ctx.pages()[0]
    const sw=ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker',{timeout:7000})
    const id=new URL(sw.url()).host
    const url='https://www.bilibili.com/video/BV1FJ411u7ck/'
    await page.goto(url,{waitUntil:'domcontentloaded'})
    await page.waitForFunction(()=>document.querySelector('video')?.readyState>=2)
    const video=()=>page.evaluate(()=>{
      const v=document.querySelector('video')
      return {paused:v.paused,t:v.currentTime,d:v.duration,hidden:document.hidden}
    })
    assert.ok((await video()).d<90)
    const browser=await ctx.browser().newBrowserCDPSession()
    const {targetInfos}=await browser.send('Target.getTargets',{filter:[{type:'tab'}]})
    const tab=targetInfos.find(t=>t.url.startsWith(url))
    await browser.send('Extensions.triggerAction',{id,targetId:tab.targetId})
    const tabId=await sw.evaluate(async()=> (await chrome.tabs.query({active:true}))[0].id)
    const history=()=>sw.evaluate(tabId=>chrome.tabs.sendMessage(tabId,{op:'history',all:true}),tabId)
    async function open(){
      const p=await ctx.newPage()
      await p.goto('chrome-extension://'+id+'/popup.html')
      await page.bringToFront()
      await p.reload()
      await p.waitForFunction(()=>!document.querySelector('#toggle').disabled)
      return p
    }
    let popup=await open()
    const click=button=>popup.locator('#'+button).evaluate(b=>b.click())
    await popup.locator('body').screenshot({path:'.work/whole-start.png'})
    await click('whole')
    await wait(1500)
    const first=await video()
    console.log('start',first,await popup.locator('#hint').innerText(),await popup.locator('#phase').innerText())
    assert.ok(first.paused)
    assert.equal((await history()).whole.stage,'running')
    await popup.close()
    const other=await ctx.newPage()
    await other.bringToFront()
    await wait(500)
    const background=()=>sw.evaluate(async id=>!(await chrome.tabs.get(id)).active,tabId)
    console.log('inactive tab',await background(),'document hidden',(await video()).hidden)
    assert.ok(await background(),'Expected Bilibili tab to be in background')
    async function until(condition){
      let last
      for(let i=0;i<110;i++){
        const h=await history()
        const p=h.whole
        if(p.done!==last){console.log('progress',p.done,p.total,p.stage,p.warning);last=p.done}
        const v=await video()
        assert.ok(v.paused && Math.abs(v.t-first.t)<.2)
        if(condition(p)) return h
        if(p.stage!=='running') throw Error(JSON.stringify(p))
        await wait(1000)
      }
      throw Error('timeout')
    }
    await until(p=>p.done>=2)
    popup=await open()
    await popup.locator('body').screenshot({path:'.work/whole-progress.png'})
    await click('toggle')
    await wait(700)
    const stopped=await history()
    console.log('stopped',stopped.whole)
    assert.equal(stopped.whole.stage,'stopped')
    await click('whole')
    await wait(800)
    assert.ok((await history()).whole.restored>=stopped.whole.done)
    await popup.close()
    await other.bringToFront()
    const result=await until(p=>p.stage==='complete')
    console.log('completed',result.whole,result.rows.length,'cues',Math.max(...result.rows.map(r=>r.end)))
    assert.equal(result.whole.total,result.whole.done)
    assert.ok(result.rows.length && result.rows.some(r=>r.end>first.d-10))
    popup=await open()
    await popup.locator('body').screenshot({path:'.work/whole-end.png'})
    const download=popup.waitForEvent('download',{timeout:5000})
    await click('save')
    const text=fs.readFileSync(await (await download).path(),'utf-8')
    assert.equal(text.split(' --> ').length-1,result.rows.length)
    assert.match(text,/[a-z]/i)
    assert.match(text,/[一-龥]/)
    // Reopen the video with no content script. The extension must still offer
    // a local SRT, and changing language must not export the previous variant.
    await popup.close()
    await page.reload({waitUntil:'domcontentloaded'})
    await page.waitForFunction(()=>document.querySelector('video')?.readyState>=2)
    await page.evaluate(()=>document.querySelector('video').pause())
    await browser.send('Extensions.triggerAction',{id,targetId:tab.targetId})
    popup=await open()
    await popup.locator('#target').selectOption('ja')
    await popup.waitForFunction(()=>document.querySelector('#save').disabled)
    await popup.locator('#target').selectOption('zh')
    await popup.waitForFunction(()=>!document.querySelector('#save').disabled)
    const restored=popup.waitForEvent('download',{timeout:5000})
    await click('save')
    assert.equal(fs.readFileSync(await (await restored).path(),'utf-8'),text)
    console.log('Reopened cached SRT identical')
    await click('toggle')
    await wait(1400)
    const replay=await history()
    assert.equal(replay.local.restored,result.whole.total)
    assert.equal(replay.local.written,0)
    console.log('SRT and playback cache verified',replay.local)
  } finally {await ctx.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
