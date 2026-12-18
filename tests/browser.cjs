// Run with Playwright and Chrome for Testing. The only audio sent is a synthetic test sentence.
const {chromium}=require('playwright')
const path=require('node:path')
const fs=require('node:fs')
const assert=require('node:assert/strict')
const ext=path.resolve('extension')
const wait=ms=>new Promise(r=>setTimeout(r,ms))
async function run(){
 const ctx=await chromium.launchPersistentContext('',{channel:'chromium',headless:true,
   args:['--enable-unsafe-extension-debugging','--autoplay-policy=no-user-gesture-required','--disable-extensions-except='+ext,'--load-extension='+ext],
   ignoreDefaultArgs:['--mute-audio'],viewport:{width:1000,height:700}})
 try{
 const sw=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker',{timeout:7000})
 const id=new URL(sw.url()).host
 const page=ctx.pages()[0]
 const zh=process.argv.includes('--zh')
 const browser=await ctx.browser().newBrowserCDPSession()
 const sound=fs.readFileSync(zh?'.work/chinese.wav':'.work/sample.wav').toString('base64')
 await page.route('https://www.bilibili.com/video/BVtest/',r=>r.fulfill({contentType:'text/html',body:
   '<body style="background:#ddd"><main><video style="width:950px;height:540px;background:#26364a" controls src="data:audio/wav;base64,'+sound+'"></video></main></body>'}))
 await page.goto('https://www.bilibili.com/video/BVtest/')
 await page.bringToFront()
 const tabs=(await browser.send('Target.getTargets',{filter:[{type:'tab'}]})).targetInfos;console.log(tabs.map(t=>[t.type,t.url.slice(0,60)])); await browser.send('Extensions.triggerAction',{id,targetId:tabs.find(t=>t.type==='tab').targetId})
 await wait(400)
 console.log('tabs',await sw.evaluate(async()=> (await chrome.tabs.query({active:true})).map(t=>[t.id,t.url])))
 let popup=ctx.pages().find(p=>p.url().endsWith('popup.html'))
 if(!popup){
  console.log('popup targets',(await browser.send('Target.getTargets')).targetInfos.map(t=>[t.type,t.url.slice(0,70)]))
  popup=await ctx.newPage()
  await popup.goto('chrome-extension://'+id+'/popup.html')
  await page.bringToFront()
  await popup.reload()
 }
 await wait(500)
 await popup.locator('body').screenshot({path:'.work/popup.png'})
 if(zh) await popup.locator('#src').selectOption('zh')
 await popup.locator('#toggle').evaluate(b=>b.click())
 await wait(900)
 const state=()=>sw.evaluate(()=>chrome.runtime.sendMessage({to:'audio',op:'state'}).catch(e=>e.message))
 const hist=()=>sw.evaluate(async()=>chrome.tabs.sendMessage((await chrome.tabs.query({active:true}))[0].id,{op:'history',all:true}).catch(e=>e.message))
 console.log('state',await state())
 if(!popup.isClosed()) console.log('hint',await popup.locator('#hint').innerText())
 assert.ok((await state()).doc)
 await page.evaluate(()=>document.querySelector('video').play())
 let seen=false
 for(let i=0;i<24;i++){
  await wait(1000)
  const h=await hist()
  const caption=await page.locator('#tingyi-overlay').evaluate(e=>e.shadowRoot?.textContent)
  console.log(i,(await state()).busy,(await state()).warning,h?.count,caption)
  if(h.last?.engine==='Index-Translate' && caption){
   seen=true
   await page.screenshot({path:'.work/subtitles.png'})
   if(await page.evaluate(()=>document.querySelector('video').ended) && !(await state()).busy)break
  }
 }
 console.log(JSON.stringify(await hist()))
 assert.ok(seen,'Expected live Index-Translate captions')
 await page.evaluate(()=>document.querySelector('main').requestFullscreen())
 await wait(300)
 assert.ok(await page.locator('main #tingyi-overlay').count())
 await page.evaluate(()=>document.exitFullscreen())
 await page.evaluate(()=>document.querySelector('video').currentTime=1)
 await wait(300)
 assert.equal(await page.locator('#tingyi-overlay').evaluate(e=>e.shadowRoot.textContent),'')
 await popup.locator('#toggle').evaluate(b=>b.click())
 await wait(300)
 assert.equal(await page.locator('#tingyi-overlay').count(),0)
 assert.ok((await hist()).count>0)
 await wait(1100)
 const download=popup.waitForEvent('download',{timeout:4000})
 await popup.locator('#save').evaluate(b=>b.click())
 const file=await download
 const text=fs.readFileSync(await file.path(),'utf-8')
 console.log(text)
 assert.match(text,/00:00:.* --> 00:00:/)
 assert.match(text,/[a-zA-Z]/)
 assert.match(text,/[一-龥]/)
 console.log('passed')
 }finally{await ctx.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1})
