// Drive the actual MV3 worker, injected queue and IndexedDB in a clean profile.
// Default run uses a small synthetic DASH index and mock model responses.
const {chromium}=require('playwright')
const {resolve}=require('node:path')
const fs=require('node:fs')
const assert=require('node:assert/strict')
const ext=resolve(process.env.TINGYI_EXTENSION || 'extension')
const url='https://www.bilibili.com/video/BV1kT4y1w7sF/?p=4'
const online=process.argv.includes('--online')
const wait=ms=>new Promise(r=>setTimeout(r,ms))
async function main(){
  fs.mkdirSync('.work',{recursive:true})
  const ctx=await chromium.launchPersistentContext('',{
    channel:'chromium',headless:true,args:['--enable-unsafe-extension-debugging',
      '--disable-extensions-except='+ext,'--load-extension='+ext]
  })
  try{
    ctx.setDefaultTimeout(12000)
    const page=ctx.pages()[0]
    const sw=ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker')
    const id=new URL(sw.url()).host
    if(!online) await ctx.route(/^https?:/,route=>route.request().url()===url
      ?route.fulfill({contentType:'text/html',body:'<video width="800" height="480"></video>'}):route.abort())
    await page.goto(url,{waitUntil:'domcontentloaded',timeout:30000})
    if(online) await page.waitForFunction(()=>document.querySelector('video')?.readyState>=2)
    await page.evaluate(()=>document.querySelector('video').pause())
    const dev=await ctx.browser().newBrowserCDPSession()
    const {targetInfos}=await dev.send('Target.getTargets',{filter:[{type:'tab'}]})
    const current=targetInfos.find(t=>t.url.startsWith(url.split('?')[0]))
    await dev.send('Extensions.triggerAction',{id,targetId:current.targetId})
    const tabId=await sw.evaluate(async()=> (await chrome.tabs.query({active:true}))[0].id)
    const inject=()=>sw.evaluate(tabId=>chrome.scripting.executeScript({
      target:{tabId},func:()=>globalThis.queueLog}),tabId)
    if(!online) await sw.evaluate(async tabId=>chrome.scripting.executeScript({
      target:{tabId},func:()=>{
        const log=globalThis.queueLog={opened:[],requests:[]}
        const names=['课程导读','采样与重建','离散时间信号','信号与系统','离散傅里叶变换','滤波器设计','课程总结']
        const list=names.map((part,i)=>({part,page:i+1,cid:2001+i,duration:i===2?16:8}))
        let current
        globalThis.OfflineAudioContext=class{
          async decodeAudioData(){
            return {duration:8,length:128000,numberOfChannels:1,getChannelData:()=>new Float32Array(8*16000).fill(.1)}
          }
        }
        globalThis.fetch=async(url,opts)=>{
          const u=new URL(url)
          if(u.pathname.endsWith('/pagelist')) return Response.json({code:0,data:list})
          if(u.pathname.endsWith('/playurl')){
            const cid=u.searchParams.get('cid')
            current=Number(cid)-2000
            log.opened.push(current)
            const audio=[{codecs:'mp4a.40.2',mimeType:'audio/mp4',baseUrl:'https://cdn.bilivideo.com/'+cid+'-1-30216.m4s'}]
            return Response.json({code:0,data:{dash:{audio:current===4?[]:audio}}})
          }
          if(u.pathname.endsWith('.m4s')){
            const header=new Uint8Array(128)
            const dv=new DataView(header.buffer)
            dv.setUint32(0,16)
            header.set(new TextEncoder().encode('moovsounmp4a'),4)
            const n=current===3?2:1
            dv.setUint32(16,32+n*12)
            header.set(new TextEncoder().encode('sidx'),20)
            dv.setUint32(32,1000)
            dv.setUint16(46,n)
            for(let i=0;i<n;i++){
              dv.setUint32(48+i*12,128)
              dv.setUint32(52+i*12,8000)
            }
            return new Response(header,{status:206})
          }
          if(u.pathname.endsWith('/s2tt')){
            log.requests.push(current)
            return Response.json({job_id:'mock-'+current})
          }
          if(u.pathname.endsWith('/result')) return Response.json({status:'done',
            echo:{ok:true,zh:'Lesson '+current,text:'课程 '+current}})
          if(u.pathname.endsWith('/completions')) return Response.json({choices:[{message:{content:'课程 '+current}}]})
          throw Error('unexpected URL')
        }
      }
    }),tabId)
    let popup
    async function open(){
      popup=await ctx.newPage()
      popup.on('pageerror',e=>console.error(e.message))
      await popup.goto('chrome-extension://'+id+'/popup.html')
      await page.bringToFront()
      await popup.reload()
      await popup.waitForFunction(()=>!document.getElementById('toggle').disabled)
    }
    await open()
    if(!online) await popup.evaluate(async()=>{
      const {writeBlock,saveImported,variantKey}=await import('./cache.mjs')
      const {defaults}=await import('./common.mjs')
      const rows=[{start:1,end:2,source:'Saved',target:'已保存'}]
      await saveImported('BV1kT4y1w7sF/p2',rows)
      for(const p of [1,3]) await writeBlock({video:'BV1kT4y1w7sF/p'+p,variant:variantKey(defaults),track:(2000+p)+'-1',duration:p===3?16:8},
        {id:0,start:0,end:8,engine:'Index-Translate',rows})
    })
    const click=selector=>popup.locator(selector).evaluate(button=>button.click())
    const history=()=>sw.evaluate(tabId=>chrome.tabs.sendMessage(tabId,{op:'history'}),tabId)
    const choose=p=>click('#episodeList input[value="'+p+'"]')
    const cached=p=>popup.evaluate(async p=>{
      const {cachedCues}=await import('./cache.mjs')
      const {defaults}=await import('./common.mjs')
      return cachedCues('BV1kT4y1w7sF/p'+p,await chrome.storage.local.get(defaults))
    },p)
    if(online) await popup.selectOption('#src','zh')
    await click('#queue')
    await popup.waitForFunction(()=>document.querySelector('#episodeList input') || document.querySelector('#queueMessage.warn'))
    if(!await popup.locator('#episodeList input').count()) throw Error(await popup.locator('#queueMessage').textContent())
    if(online){
      await choose(3)
    } else {
      assert.equal(await popup.locator('#episodeList input:disabled').count(),2)
      await click('#allEpisodes')
      await choose(6)
      await choose(7)
      await popup.locator('body').screenshot({path:'.work/queue-list.png'})
    }
    await click('#runQueue')
    await popup.waitForFunction(()=>document.querySelector('#runQueue.stop') || document.querySelector('#queueMessage.warn'))
    if(!await popup.locator('#runQueue.stop').count()) throw Error(await popup.locator('#queueMessage').textContent())
    if(!online){
      await popup.locator('body').screenshot({path:'.work/queue-active.png'})
      await click('#queueBack')
      await popup.waitForFunction(()=>document.getElementById('toggle').textContent.includes('停止分集'))
      assert.ok(await popup.evaluate(()=>document.querySelector('#home header').clientHeight<=36))
      await popup.locator('body').screenshot({path:'.work/queue-home.png'})
    }
    await popup.close()
    const other=await ctx.newPage()
    let q
    for(let n=0;n<100;n++){
      await wait(500)
      q=(await history()).whole
      if(q?.stage!=='running' || (online && q.segments>=3)) break
    }
    console.log('progress',q.stage,q.done,q.segments,q.results)
    await other.close()
    await open()
    if(online){
      await click('#toggle')
      assert.ok(q.segments>=2)
      assert.equal(q.current,3)
      assert.equal((await cached(4)).length,0)
      const saved=await cached(3)
      assert.ok(saved.length && saved.some(r=>/[a-zA-Z]/.test(r.target)))
      await popup.close()
      await page.goto(url.replace('p=4','p=3'),{waitUntil:'domcontentloaded',timeout:30000})
      await page.waitForFunction(()=>document.querySelector('video')?.readyState>=2)
      await page.evaluate(t=>{const v=document.querySelector('video');v.pause();v.currentTime=t},saved[0].start+.02)
      await dev.send('Extensions.triggerAction',{id,targetId:current.targetId})
      await open()
      await click('#toggle')
      await page.waitForFunction(text=>document.getElementById('tingyi-overlay')?.shadowRoot.textContent.includes(text),saved[0].target)
      const restored=(await history()).local.restored
      assert.ok(restored>=2)
      console.log('P4 to P3: cached captions',saved.length,'reused blocks',restored)
      await click('#toggle')
      return
    }
    assert.equal(q.stage,'partial')
    assert.deepEqual(q.results.map(r=>r.state),['complete','failed','complete'])
    assert.deepEqual((await inject())[0].result,{opened:[3,4,5],requests:[3,5]})
    assert.deepEqual((await cached(3)).map(r=>r.source),['Saved','Lesson 3'])
    assert.equal((await cached(4)).length,0)
    assert.equal((await cached(5))[0].target,'课程 5')
    assert.equal((await cached(6)).length,0)
    await click('#queue')
    await popup.waitForFunction(()=>document.querySelectorAll('#episodeList input:disabled').length===4)
    assert.equal(await popup.locator('#episodeList input:checked').count(),1)
    await choose(4)
    await choose(6)
    await choose(7)
    await click('#runQueue')
    await popup.waitForFunction(()=>document.querySelector('#runQueue.stop'))
    await click('#runQueue')
    await popup.waitForFunction(()=>!document.querySelector('#runQueue.stop'))
    await wait(1500)
    assert.equal((await cached(7)).length,0)
    assert.equal((await history()).whole.stage,'stopped')
    assert.equal(await popup.locator('#episodeList input:checked').count(),2)
    await click('#runQueue')
    await popup.waitForFunction(()=>document.querySelector('#runQueue.stop'))
    await popup.waitForFunction(()=>document.querySelectorAll('#episodeList input:disabled').length===6)
    assert.equal((await history()).whole.stage,'complete')
    assert.equal((await cached(6))[0].source,'Lesson 6')
    assert.equal((await cached(7))[0].source,'Lesson 7')
    assert.equal((await inject())[0].result.requests.filter(n=>n===3 || n===5).length,2)
    assert.equal(page.url(),url)
    console.log('Cache isolation, skip, retries and stop OK')
  } finally {await ctx.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
