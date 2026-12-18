// Offline MV3 integration test. The optional argument is a local SRT fixture.
// All network requests are intercepted. Never print or screenshot user captions.
const {chromium}=require('playwright')
const {resolve,join,dirname,basename}=require('node:path')
const fs=require('node:fs')
const os=require('node:os')
const assert=require('node:assert/strict')
const ext=resolve(process.env.TINGYI_EXTENSION || 'extension')
const root=resolve(os.tmpdir())
const profile=fs.mkdtempSync(join(root,'tingyi-srt-'))
const base='https://www.bilibili.com/video/BVtestSRT/'
const example='1\n00:00:01,000 --> 00:00:04,000\n欢迎回来\nWelcome back\n\n2\n00:01:30,000 --> 00:01:33,000\n再见\nGoodbye\n'
const fixture=process.argv[2]?fs.readFileSync(process.argv[2]):Buffer.from(example)
const upload=buffer=>({name:'test.srt',mimeType:'application/x-subrip',buffer})
async function visit(rows,again){
  const ctx=await chromium.launchPersistentContext(profile,{
    channel:'chromium',headless:true,args:['--enable-unsafe-extension-debugging','--autoplay-policy=no-user-gesture-required',
      '--disable-extensions-except='+ext,'--load-extension='+ext]
  })
  let requests=0
  try {
    ctx.setDefaultTimeout(6500)
    await ctx.route(/^https?:/,route=>{
      if(route.request().isNavigationRequest() && route.request().url().startsWith(base))
        return route.fulfill({contentType:'text/html',body:'<video width="800" height="480"></video>'})
      requests++
      return route.abort()
    })
    const page=ctx.pages()[0]
    const sw=ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker')
    const id=new URL(sw.url()).host
    const browser=await ctx.browser().newBrowserCDPSession()
    async function load(part){
      await page.bringToFront()
      await page.goto(base+'?p='+part+(again?'&t=35':''))
      await page.evaluate(()=>{window.player=document.querySelector('video')})
      const {targetInfos}=await browser.send('Target.getTargets',{filter:[{type:'tab'}]})
      const tab=targetInfos.find(t=>t.url.startsWith(base))
      await browser.send('Extensions.triggerAction',{id,targetId:tab.targetId})
    }
    await load(4)
    const popup=await ctx.newPage()
    popup.on('pageerror',e=>console.error('popup',e.message))
    await popup.goto('chrome-extension://'+id+'/popup.html')
    async function reopen(){
      await page.bringToFront()
      await popup.reload()
      await popup.waitForFunction(()=>!document.getElementById('toggle').disabled)
    }
    await reopen()
    const checkGenerated=async create=>popup.evaluate(async create=>{
      const {writeBlock,cachedCues,variantKey}=await import('./cache.mjs')
      const {defaults}=await import('./common.mjs')
      const video='BVtestSRT/p4'
      if(create) await writeBlock({video,variant:variantKey(defaults),duration:2400},{
        id:0,start:0,end:8,engine:'Index-Echo',rows:[{start:1,end:2,source:'lesson',target:'课程'}]
      })
      const rows=await cachedCues(video,defaults)
      return rows.length===1 && rows[0].source==='lesson'
    },create)
    const click=selector=>popup.locator(selector).evaluate(b=>b.click())
    const label=async text=>{
      try {await popup.waitForFunction(t=>document.getElementById('toggle').textContent===t,text)}
      catch(e){
        console.log('Expected',text,'actual',await popup.locator('#toggle').innerText(),await popup.locator('#hint').innerText())
        throw e
      }
    }
    const choose=async buffer=>{
      const event=popup.waitForEvent('filechooser')
      await click('#import')
      await (await event).setFiles(upload(buffer))
    }
    const show=async()=>{
      await label('停止显示')
      assert.equal(await popup.locator('#count').innerText(),rows.length+' 条')
      for(const row of [rows[0],rows.at(-1),rows[rows.length>>1],rows[0]]){
        await page.evaluate(time=>{
          player.currentTime=time
          player.dispatchEvent(new Event('seeked'))
        },(row.start+row.end)/2)
        const match=await page.evaluate(r=>{
          const value=document.getElementById('tingyi-overlay')?.shadowRoot.textContent
          return value?.includes(r.target) && value.includes(r.source)
        },row)
        assert.ok(match,'caption did not match video time')
      }
      await page.evaluate(()=>{player.currentTime=0;player.dispatchEvent(new Event('seeked'))})
      assert.equal(await page.evaluate(()=>document.getElementById('tingyi-overlay').shadowRoot.textContent),'')
      assert.equal(await sw.evaluate(async()=> (await chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT']})).length),0)
    }
    if(!again){
      if(!process.argv[2]) await popup.locator('body').screenshot({path:'.work/srt-start.png'})
      assert.ok(await checkGenerated(true))
      await choose(fixture)
      await show()
      assert.ok(await checkGenerated(false))
      if(!process.argv[2]){
        // Actual advancing media clock, served entirely from a short silent WAV blob.
        await page.evaluate(async()=>{
          const data=new Uint8Array(44+8*8000).fill(128)
          const view=new DataView(data.buffer)
          const tag=(i,t)=>data.set(new TextEncoder().encode(t),i)
          tag(0,'RIFF');view.setUint32(4,data.length-8,true);tag(8,'WAVEfmt ')
          view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true)
          view.setUint32(24,8000,true);view.setUint32(28,8000,true);view.setUint16(32,1,true)
          view.setUint16(34,8,true);tag(36,'data');view.setUint32(40,data.length-44,true)
          player.src=URL.createObjectURL(new Blob([data],{type:'audio/wav'}))
          await player.play()
        })
        await page.waitForFunction(()=>document.getElementById('tingyi-overlay').shadowRoot.textContent.includes('Welcome back'))
        await page.evaluate(()=>player.pause())
        await popup.waitForFunction(()=>document.getElementById('original').textContent==='Welcome back')
        await popup.locator('body').screenshot({path:'.work/srt-local.png'})
        await click('[data-mode=source]')
        await page.waitForFunction(()=>document.getElementById('tingyi-overlay').shadowRoot.textContent==='Welcome back')
        await click('[data-mode=both]')
        await page.evaluate(()=>{player.currentTime=5})
        await page.waitForFunction(()=>!document.getElementById('tingyi-overlay').shadowRoot.textContent)
      }
      await click('#toggle')
      await label('显示本地字幕')
      if(!process.argv[2]){
        await click('#library summary')
        await popup.waitForFunction(()=>document.getElementById('cacheTip').textContent.includes('清理分集'))
        await popup.locator('body').screenshot({path:'.work/srt-cache.png'})
        await click('#library summary')
      }
      await choose(Buffer.from('broken'))
      await popup.waitForFunction(()=>document.getElementById('hint').textContent.includes('时间码'))
      await reopen()
      await label('显示本地字幕')
      const download=popup.waitForEvent('download')
      await click('#save')
      const data=fs.readFileSync(await (await download).path(),'utf8')
      const {parseSrt}=await import('../extension/srt.mjs')
      assert.ok(JSON.stringify(parseSrt(data))===JSON.stringify(rows),'SRT round trip failed')
      await click('#onlineMode')
      await label('开始听译')
      await popup.selectOption('#model','9B')
      await click('#localMode')
      await label('显示本地字幕')
    } else {
      await label('显示本地字幕')
      await click('#toggle')
      await show()
      await page.evaluate(()=>history.pushState({},'','?p=5'))
      await page.waitForFunction(()=>!document.getElementById('tingyi-overlay'))
      await load(5)
      await reopen()
      await label('开始听译')
      assert.equal(await popup.locator('#origins').isVisible(),false)
      await load(4)
      await reopen()
      await label('显示本地字幕')
      await choose(Buffer.from('1\n00:00:01,000 --> 00:00:03,000\n<img src=x>\n'))
      await label('停止显示')
      await page.evaluate(()=>{player.currentTime=2;player.dispatchEvent(new Event('seeked'))})
      assert.ok(await page.evaluate(()=>{
        const root=document.getElementById('tingyi-overlay').shadowRoot
        return root.textContent==='<img src=x>' && !root.querySelector('img')
      }))
      await click('#toggle')
      await label('显示本地字幕')
      await click('#library summary')
      await click('#removeSrt')
      await click('#removeSrt')
      await label('开始听译')
      await reopen()
      assert.equal(await popup.locator('#origins').isVisible(),false)
      assert.ok(await checkGenerated(false),'removing SRT must retain online captions')
      await choose(fixture)
      await label('停止显示')
      await click('#toggle')
      await label('显示本地字幕')
      await click('#library summary')
      await click('#forget')
      await click('#forget')
      await label('开始听译')
      assert.equal(await checkGenerated(false),false)
      await reopen()
      assert.equal(await popup.locator('#origins').isVisible(),false)
    }
    assert.equal(requests,0)
    console.log({again,cues:rows.length,requests})
  } finally {await ctx.close()}
}
async function main(){
  const {parseSrt,readSrt}=await import('../extension/srt.mjs')
  const rows=parseSrt(await readSrt(new File([fixture],'test.srt')))
  fs.mkdirSync('.work',{recursive:true})
  try {
    await visit(rows,false)
    await visit(rows,true)
  } finally {
    if(dirname(profile)===root && basename(profile).startsWith('tingyi-srt-'))
      fs.rmSync(profile,{recursive:true,force:true,maxRetries:4})
  }
}
main().catch(e=>{console.error(e);process.exitCode=1})
