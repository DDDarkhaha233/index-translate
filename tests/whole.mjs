import test from 'node:test'
import assert from 'node:assert/strict'
import {WholeVideo} from '../extension/whole.mjs'
import {transcribe} from '../extension/ahead.mjs'

const sample=id=>({id,start:id*8,end:(id+1)*8,duration:8,rate:1,frames:[new Float32Array(320)]})
const cached=id=>({...sample(id),rows:[],engine:''})
function setup(overrides={}){
  const video={paused:false,currentTime:27,pause(){this.paused=true}}
  const clips=[],commits=[],reports=[]
  const task=new WholeVideo({
    video,life:new AbortController(),cfg:{model:'35B-A3B'},
    track:{duration:40,cuts:new Map(),async clip(id){clips.push(id);return sample(id)}},
    render(){},report(p){reports.push(p)},sleep:async()=>{},
    transcribe:async()=>({rows:[],engine:''}),
    store:async id=>{commits.push(id);return true},...overrides
  })
  return {task,video,clips,commits,reports}
}
async function finish(task,cache=[]){
  try { task.start(cache);await task.finished;return task.status().whole }
  finally {task.stop()}
}
test('整片从头补齐空缺，暂停且不跳转，含静音段，最多两个并发',async()=>{
  let pending=0,peak=0
  const {task,video,clips,commits}=setup({transcribe:async()=>{
    pending++;peak=Math.max(peak,pending)
    await new Promise(resolve=>setTimeout(resolve,5))
    pending--
    return {rows:[],engine:''}
  }})
  const status=await finish(task,[cached(1),cached(3)])
  assert.ok(video.paused)
  assert.equal(video.currentTime,27)
  assert.deepEqual(clips,[0,2,4])
  assert.deepEqual(commits,[0,2,4])
  assert.equal(peak,2)
  assert.equal(status.restored,2)
  assert.equal(status.stage,'complete')
  assert.equal(status.percent,100)
})
test('整片已缓存时零读取、零请求、零写入',async()=>{
  const {task,clips,commits}=setup()
  const status=await finish(task,[0,1,2,3,4].map(cached))
  assert.equal(status.stage,'complete')
  assert.equal(status.restored,5)
  assert.deepEqual(clips,[])
  assert.deepEqual(commits,[])
})
test('等待写入回执且写入失败不报告完成',async()=>{
  let release
  const ack=new Promise(resolve=>{release=resolve})
  const {task}=setup({store:()=>ack})
  task.start([0,1,2,3].map(cached))
  await new Promise(resolve=>setTimeout(resolve,0))
  assert.equal(task.status().whole.done,4)
  release(false)
  await task.finished
  assert.equal(task.status().whole.stage,'partial')
  assert.equal(task.status().whole.percent,80)
  assert.match(task.warning,/缓存/)
  task.stop()
})
test('限流后重试，单段连续失败仍会继续其他片段并允许补译',async()=>{
  const attempts={}
  const {task,commits}=setup({transcribe:async({id})=>{
    attempts[id]=(attempts[id]||0)+1
    if(id===0 && attempts[id]===1) throw Object.assign(Error('busy'),{status:429})
    if(id===2) throw Error('failed')
    return {rows:[],engine:''}
  }})
  const status=await finish(task)
  assert.equal(attempts[0],2)
  assert.equal(attempts[2],3)
  assert.equal(status.stage,'partial')
  assert.equal(status.failed,1)
  assert.equal(status.done,4)
  const again=setup()
  await finish(again.task,commits.map(cached))
  assert.deepEqual(again.clips,[2])
})
test('用户停止任务后不再提交待处理片段',async()=>{
  let resume
  const later=new Promise(resolve=>{resume=resolve})
  const {task,commits,clips}=setup({transcribe:()=>later})
  task.start()
  await new Promise(resolve=>setTimeout(resolve,0))
  task.stop()
  resume({rows:[],engine:''})
  await task.finished
  assert.deepEqual(commits,[])
  assert.equal(clips.length,2)
  assert.equal(task.status().whole.stage,'stopped')
})
test('整片优先选用最终译文，合并行时保留逐句初译',async()=>{
  const api={recognize:async()=>({segs:[{zh:'A',tgt:'甲',st:0,et:2},{zh:'B',tgt:'乙',st:3,et:5}]}),
    translate:async()=> '一\n二'}
  const cfg={model:'9B'}
  const signal=new AbortController().signal
  const r=await transcribe(sample(2),cfg,api,signal)
  assert.equal(r.engine,'Index-Translate')
  assert.equal(r.rows[1].start,19)
  assert.equal(r.rows[1].target,'二')
  api.translate=async()=>'合并'
  const fallback=await transcribe(sample(2),cfg,api,signal)
  assert.equal(fallback.fallback,true)
  assert.equal(fallback.rows[1].target,'乙')
})
