import test from 'node:test'
import assert from 'node:assert/strict'
import {scopeFor,videoId,compatible,validBlock,coverage} from '../extension/cache.mjs'
import {Ahead} from '../extension/ahead.mjs'
import {defaults} from '../extension/common.mjs'

const url='https://www.bilibili.com/video/BV1234Abcd/'
const timing={duration:100,track:'1685-1'}
const scope=scopeFor({url},defaults,timing)
const rows=[{start:8.42,end:12,source:'a',target:'甲'}]
const block={id:1,start:8.35,end:15.9,engine:'Index-Translate',rows}
test('同视频忽略链接来源、起播时间、样式和两种预读策略，分集独立',()=>{
  assert.equal(videoId(url+'?spm_id_from=test&t=7&p=1'),videoId(url))
  assert.equal(videoId(url.slice(0,-1)),videoId(url))
  assert.notEqual(videoId(url+'?p=2'),videoId(url))
  assert.notEqual(videoId(url.toLowerCase()),videoId(url))
  assert.equal(videoId('https://www.bilibili.com/bangumi/play/ep123?x=2'),'bangumi/ep123')
  assert.equal(videoId('https://www.bilibili.com/list/123?bvid=BV1234Abcd'),videoId(url))
  assert.deepEqual(scopeFor({url},{...defaults,mode:'source',timing:'continuous',size:35},timing),scope)
  for(const cfg of [{target:'ja'},{src:'en'},{model:'2B'}])
    assert.notEqual(scopeFor({url},{...defaults,...cfg},timing).variant,scope.variant)
})
test('无痕、直播、分集不明或关闭缓存时不持久化',()=>{
  assert.equal(scopeFor({url,incognito:true},defaults,timing),null)
  assert.equal(scopeFor({url},{...defaults,cache:false},timing),null)
  assert.equal(scopeFor({url},defaults,{duration:Infinity}),null)
  assert.equal(videoId('https://live.bilibili.com/123'),null)
  assert.equal(videoId('https://www.bilibili.com/list/123'),null)
})
test('音轨替换、时长不符、损坏或翻译未完成不复用，静音可复用',()=>{
  const item={...scope,...block}
  assert.ok(compatible(item,scope))
  assert.equal(compatible({...item,track:'999'},scope),false)
  assert.equal(compatible({...item,duration:50},scope),false)
  assert.equal(validBlock({...block,rows:[{...rows[0],target:''}]}),false)
  assert.equal(validBlock({...block,rows:[{...rows[0],end:25}]}),false)
  assert.equal(validBlock({...block,rows:[]}),true)
  assert.deepEqual(coverage([{start:4,end:5},{start:0,end:2},{start:2.1,end:3}]),[[0,3],[4,5]])
})
test('恢复实际切点和已缓存内容，只请求未覆盖的时间段',()=>{
  const requests=[],rendered=[]
  const track={duration:100,cuts:new Map(),clip(id){requests.push(id);return new Promise(()=>{})}}
  const video={currentTime:9,playbackRate:1,paused:false,pause(){throw Error('不应暂停')}}
  const a=new Ahead({track,video,life:new AbortController(),cfg:defaults,
    render:r=>rendered.push(r.target),message(){}})
  try {
    a.start([block])
    assert.equal(track.cuts.get(8),133600)
    assert.equal(track.cuts.get(16),254400)
    assert.deepEqual(requests,[2])
    assert.deepEqual(rendered,['甲'])
  } finally {a.stop()}
})
