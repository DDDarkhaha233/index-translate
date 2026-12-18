// Two independent temporary browser profiles. No external pages or models.
const {chromium}=require('playwright')
const fs=require('node:fs')
const {resolve}=require('node:path')
const assert=require('node:assert/strict')
const ext=resolve(process.env.TINGYI_EXTENSION || 'extension')
const base='https://www.bilibili.com/video/BVtestParts/'
const wait=ms=>new Promise(r=>setTimeout(r,ms))

async function run(archive){
  const ctx=await chromium.launchPersistentContext('',{
    channel:'chromium',headless:true,args:['--enable-unsafe-extension-debugging',
      '--disable-extensions-except='+ext,'--load-extension='+ext]
  })
  let requests=0
  try{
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
    await page.goto(base+'?p=4')
    const cdp=await ctx.browser().newBrowserCDPSession()
    const {targetInfos}=await cdp.send('Target.getTargets',{filter:[{type:'tab'}]})
    await cdp.send('Extensions.triggerAction',{id,targetId:targetInfos.find(t=>t.url.startsWith(base)).targetId})
    const popup=await ctx.newPage()
    await popup.goto('chrome-extension://'+id+'/popup.html')
    const errors=[]
    popup.on('pageerror',e=>errors.push(e.message))
    await popup.evaluate(async destination=>{
      const {writeBlock,saveImported,variantKey}=await import('./cache.mjs')
      const {defaults}=await import('./common.mjs')
      const rows=(n)=>[{start:1,end:3,target:'课程 '+n,source:'Lesson '+n}]
      if(destination){
        await saveImported('BVtestParts/p2',rows('existing'))
        return
      }
      await saveImported('BVtestPartsMore/p1',rows('other'))
      await saveImported('BVtestParts/p2',rows(2))
      await saveImported('BVtestParts/p4',rows('local'))
      for(const n of [1,3,4,5,10]){
        const video='BVtestParts/p'+n
        const scope={video,duration:n===3?100:8,variant:variantKey(defaults)}
        await writeBlock(scope,{id:n===5?'capture-0':0,start:0,end:8,engine:'Index-Translate',rows:rows(n)})
      }
    },!!archive)
    await page.bringToFront()
    await popup.reload()
    const click=selector=>popup.locator(selector).evaluate(e=>e.click())
    const ready=()=>popup.waitForFunction(()=>!document.getElementById('transfer').hasAttribute('aria-busy'))
    await popup.waitForFunction(()=>!document.getElementById('toggle').disabled)
    await click('#parts')
    await ready()
    const details=()=>popup.locator('#partList .part').count()
    if(!archive){
      assert.equal(await details(),6)
      assert.equal(await popup.locator('#partList .part b').last().innerText(),'P10')
      await popup.locator('#partList select').selectOption({index:1})
      await click('.part:nth-child(5) input')
      await popup.locator('body').screenshot({path:'.work/parts-export.png'})
      const download=popup.waitForEvent('download')
      await click('#processParts')
      const file=await download
      assert.equal(file.suggestedFilename(),'听译-BVtestParts-5集.zip')
      const buffer=fs.readFileSync(await file.path())
      fs.writeFileSync('.work/parts-test.zip',buffer)
      assert.equal(requests,0)
      assert.deepEqual(errors,[])
      return buffer
    }
    assert.equal(await details(),1)
    const choose=async files=>{
      const picker=popup.waitForEvent('filechooser')
      await click('#chooseParts')
      await (await picker).setFiles(files)
      await ready()
    }
    const zip={name:'transfer.zip',mimeType:'application/zip',buffer:archive}
    await choose(zip)
    assert.equal(await details(),5)
    assert.equal(await popup.locator('.part input:checked').count(),4)
    await popup.locator('body').screenshot({path:'.work/parts-import.png'})
    await click('#processParts')
    await ready()
    const originals=()=>popup.evaluate(async()=>{
      const {readImported}=await import('./cache.mjs')
      const result=[]
      for(const n of [1,2,3,4,5,10]) result.push((await readImported('BVtestParts/p'+n))[0]?.source || '')
      return result
    })
    assert.deepEqual(await originals(),['Lesson 1','Lesson existing','Lesson 3','Lesson 4','','Lesson 10'])
    const {subtitleFiles}=await import('../extension/archive.mjs')
    const files=await subtitleFiles([new File([archive],'batch.zip')])
    await choose(await Promise.all(files.slice(0,2).map(async f=>({
      name:f.name,mimeType:'application/x-subrip',buffer:Buffer.from(await f.arrayBuffer())
    }))))
    assert.equal(await popup.locator('.part input:checked').count(),0)
    await click('#allParts')
    await click('#processParts')
    await ready()
    assert.equal((await originals())[1],'Lesson 2')
    // A concurrent addition on the destination must roll back earlier writes.
    assert.ok(await popup.evaluate(async()=>{
      const {importSeries,readImported}=await import('./cache.mjs')
      const rows=await readImported('BVtestParts/p1')
      try{
        await importSeries('BVtestParts',[{video:'BVtestParts/p7',rows},{video:'BVtestParts/p2',rows}])
      } catch {return !(await readImported('BVtestParts/p7')).length}
      return false
    }))
    await click('#back')
    await ready()
    await popup.waitForFunction(()=>document.getElementById('toggle').textContent==='显示本地字幕')
    await click('#toggle')
    await popup.waitForFunction(()=>document.getElementById('toggle').textContent==='停止显示')
    await page.evaluate(()=>{document.querySelector('video').currentTime=2})
    await page.waitForFunction(()=>document.getElementById('tingyi-overlay')?.shadowRoot.textContent.includes('Lesson 4'))
    await wait(100)
    assert.equal(requests,0)
    assert.deepEqual(errors,[])
    console.log('Two profiles: ZIP, part selection, multiple SRTs, conflicts, rollback, P4 playback OK. Network requests:',requests)
  } finally {await ctx.close()}
}
fs.mkdirSync('.work',{recursive:true})
run().then(run).catch(e=>{console.error(e);process.exitCode=1})
