import test from 'node:test'
import assert from 'node:assert/strict'
import {EpisodeQueue} from '../extension/queue.mjs'
import {defaults} from '../extension/common.mjs'
import {variantKey,episodeCache} from '../extension/cache.mjs'
import {episodeList} from '../extension/sources.mjs'

const items=[1,2,3].map(p=>({p,cid:String(p+100),duration:16}))
const base={video:'BVtest/p1',variant:variantKey(defaults),duration:16,track:'101-1',rows:[],engine:''}
const blocks=[0,1].map(id=>({...base,id,start:8*id,end:8*(id+1)}))
test('只跳过整集同一配置的缓存和导入的 SRT，静音段也计入进度',()=>{
  const inspect=(data,cfg=defaults)=>episodeCache(items,'BVtest',cfg,data)[0]
  assert.ok(inspect(blocks).complete)
  assert.equal(inspect(blocks.slice(1)).saved,1)
  assert.ok(!inspect(blocks,{...defaults,target:'ja'}).complete)
  assert.ok(!inspect(blocks.map(b=>({...b,track:'102-1'}))).complete)
  assert.ok(!inspect(blocks.map(b=>({...b,duration:19}))).complete)
  assert.ok(!inspect(blocks.map(b=>({...b,id:'capture-'+b.id}))).complete)
  assert.ok(inspect([{video:base.video,variant:'srt:v1',rows:[{}]}]).local)
})
test('仅保留有效的公开分集，按集号排序，不附带页面参数',async t=>{
  const url='https://www.bilibili.com/video/BV1kT4y1w7sF/?p=4&tracking=ignored'
  t.mock.method(globalThis,'fetch',async(endpoint,options)=>{
    assert.equal(new URL(endpoint).search,'?bvid=BV1kT4y1w7sF')
    assert.equal(options.credentials,'omit')
    return Response.json({code:0,data:[{page:5,cid:35,duration:45},{page:3,cid:33,duration:30},
      {page:2,cid:null,duration:25},{page:3,cid:40,duration:80}]})
  })
  assert.deepEqual((await episodeList(url,new AbortController().signal)).map(i=>i.p),[3,5])
})
function mock(overrides={}){
  const seen=[],written=[]
  const q=new EpisodeQueue({items,cfg:defaults,report(){},
    open:async(_,item)=>{
      seen.push(item.p)
      return {duration:16,cuts:new Map(),clip:async id=>({start:8*id,end:8*(id+1)})}
    },
    load:async item=>({blocks:item.p===1?blocks:item.p===2?blocks.slice(0,1):[]}),
    store:async(item,track,block)=>{written.push([item.p,block.id]);return true},
    recognize:async()=>({rows:[],engine:''}),...overrides})
  return {q,seen,written}
}
test('逐集补齐缺口，只有缓存提交后才算成功',async()=>{
  const {q,seen,written}=mock()
  await q.run()
  assert.deepEqual(seen,[1,2,3])
  assert.deepEqual(written,[[2,1],[3,0],[3,1]])
  assert.deepEqual(q.results.map(r=>r.state),['skipped','complete','complete'])
  assert.equal(q.status().whole.percent,100)
})
test('停止会中止当前音轨，不再读取下一集',async()=>{
  let signal
  const {q,written}=mock({open:async(_,item,s)=>{signal=s;q.stop();s.throwIfAborted()}})
  await q.run()
  assert.ok(signal.aborted)
  assert.equal(q.stage,'stopped')
  assert.equal(written.length,0)
})
test('写入异常时停止队列，避免继续上传无处保存的音频',async()=>{
  const {q,seen}=mock({store:async()=>false})
  await q.run()
  assert.deepEqual(seen,[1,2])
  assert.equal(q.stage,'partial')
  assert.equal(q.results[1].state,'failed')
  assert.match(q.warning,/缓存异常/)
})
test('重启后先跳过已完成的分集，再逐段补缺，后台最多同时识别一段',async()=>{
  let busy=0,peak=0
  const {q,seen,written}=mock({
    check:async item=>item.p===1,
    recognize:async()=>{
      peak=Math.max(peak,++busy)
      await new Promise(resolve=>setImmediate(resolve))
      busy--
      return {rows:[],engine:''}
    }
  })
  await q.run()
  assert.deepEqual(seen,[2,3])
  assert.deepEqual(written,[[2,1],[3,0],[3,1]])
  assert.equal(peak,1)
  assert.equal(q.status().whole.skipped,1)
})
test('恢复时暂时无法核对分集会进入等待状态，不误报整组失败',async()=>{
  const {q,seen}=mock({check:async()=>{throw Object.assign(Error(),{retry:true})}})
  await q.run()
  assert.equal(q.status().whole.stage,'waiting')
  assert.equal(q.status().whole.failed,0)
  assert.deepEqual(seen,[])
})
