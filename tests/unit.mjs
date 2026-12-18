import test from 'node:test'
import assert from 'node:assert/strict'
import {Segmenter,wav} from '../extension/segments.mjs'
import {cues} from '../extension/cues.mjs'
import {supported,srt} from '../extension/common.mjs'
test('只允许指定的 B 站 HTTPS 播放页',()=>{
  for(const url of ['https://www.bilibili.com/video/BV1?x=3','https://live.bilibili.com/123','https://www.bilibili.com/bangumi/play/ep1']) assert.ok(supported(url))
  for(const url of ['https://www.bilibili.com/','http://www.bilibili.com/video/BV1','https://www.bilibili.com.test.com/video/BV1',null]) assert.ok(!supported(url))
})
test('静音不生成请求，停顿分段，连续语音有上限',()=>{
  const clips=[]
  const s=new Segmenter(f=>clips.push(f.length))
  const add=(n,volume)=>{for(let i=0;i<n;i++) s.add(new Float32Array(960).fill(volume))}
  add(200,0)
  assert.deepEqual(clips,[])
  add(125,.5)
  add(12,0)
  assert.deepEqual(clips,[145])
  add(261,.3)
  assert.deepEqual(clips,[145,260])
  s.reset()
  s.flush()
  assert.equal(clips.length,2)
})
test('44.1 与 48 kHz 转 16 kHz 单声道 PCM',async()=>{
  for(const size of [882,960]){
    const view=new DataView(await wav([new Float32Array(size).fill(.5)]).arrayBuffer())
    assert.equal(view.getUint32(24,true),16000)
    assert.equal(view.getUint32(40,true),640)
    assert.equal(view.getInt16(44,true),16384)
    assert.equal(view.byteLength,684)
  }
})
test('转译保留倍速时间轴，合并行数不同的译文，过滤空结果',()=>{
  const clip={start:2,rate:1.5,duration:3}
  const echo={segs:[{st:0,et:1,zh:'Hi',tgt:'嗨'},{st:1,et:3,zh:'World',tgt:'世界'}]}
  assert.equal(cues(clip,echo)[1].start,3.5)
  assert.equal(cues(clip,echo,'你好\n世界')[0].target,'你好')
  const combined=cues(clip,echo,'你好，世界')
  assert.equal(combined.length,1)
  assert.equal(combined[0].end,6.5)
  assert.deepEqual(cues(clip,{}),[])
  assert.match(srt(combined,'both'),/00:00:02,000 --> 00:00:06,500\r\n你好，世界/)
  assert.doesNotMatch(srt(combined,'source'),/你好/)
})
