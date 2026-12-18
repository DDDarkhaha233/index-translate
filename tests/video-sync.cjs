// Online integration test. Uses a fresh Chrome for Testing profile and a public
// English lesson. The extension sends real clips to Bilibili's model services.
const {chromium}=require('playwright')
const {resolve}=require('node:path')
const assert=require('node:assert/strict')
const ext=resolve('extension')
const wait=ms=>new Promise(r=>setTimeout(r,ms))

async function main(){
  const ctx=await chromium.launchPersistentContext('',{
    channel:'chromium',headless:true,
    args:['--enable-unsafe-extension-debugging','--autoplay-policy=no-user-gesture-required',
      '--disable-extensions-except='+ext,'--load-extension='+ext]
  })
  try {
    const sw=ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker',{timeout:7000})
    const id=new URL(sw.url()).host
    const page=ctx.pages()[0]
    await page.goto('https://www.bilibili.com/video/BV1or4y1c7m8/',{waitUntil:'domcontentloaded'})
    await page.waitForFunction(()=>document.querySelector('video')?.currentTime>1)
    const browser=await ctx.browser().newBrowserCDPSession()
    const {targetInfos}=await browser.send('Target.getTargets',{filter:[{type:'tab'}]})
    const tab=targetInfos.find(t=>t.url.startsWith('https://www.bilibili.com/video/'))
    await browser.send('Extensions.triggerAction',{id,targetId:tab.targetId})
    await wait(400)
    const popup=await ctx.newPage()
    await popup.goto('chrome-extension://'+id+'/popup.html')
    await page.bringToFront()
    await popup.reload()
    await popup.waitForFunction(()=>!document.getElementById('toggle').disabled)
    await popup.locator('#toggle').evaluate(b=>b.click())
    const state=()=>popup.evaluate(()=>chrome.runtime.sendMessage({to:'worker',op:'state'}))
    const history=()=>sw.evaluate(async()=>{
      const [tab]=await chrome.tabs.query({active:true})
      return chrome.tabs.sendMessage(tab.id,{op:'history',all:true})
    })
    async function verify(minTime){
      let prepared=false
      for(let i=0;i<64;i++){
        await wait(400)
        const status=await state()
        if(!status.doc && i<12) continue
        assert.ok(status.sync,'No suitable DASH audio stream')
        const {rows}=await history()
        const {time,text}=await page.evaluate(()=>({
          time:document.querySelector('video').currentTime,
          text:document.querySelector('#tingyi-overlay')?.shadowRoot.textContent
        }))
        if(rows.some(r=>r.start>time+1 && r.start>=minTime && r.source && r.target)) prepared=true
        const cue=rows.find(r=>r.start<=time && time<r.end && text?.includes(r.source))
        if(time>=minTime && prepared && cue && text.includes(cue.target)){
          console.log('Playback',time.toFixed(2),'within cue',cue.start,cue.end,'ahead',status.ahead)
          return
        }
      }
      assert.fail('Expected pretranslated lines and a caption matching the player clock')
    }
    await verify(7.5)
    await page.evaluate(()=>document.querySelector('video').currentTime=130)
    await verify(130)
    await popup.evaluate(()=>chrome.runtime.sendMessage({to:'worker',op:'stop'}))
    assert.equal(await page.locator('#tingyi-overlay').count(),0)
    assert.ok((await history()).count>0)
  } finally { await ctx.close() }
}
main().catch(error=>{console.error(error);process.exitCode=1})
