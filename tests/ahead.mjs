import test from 'node:test'
import assert from 'node:assert/strict'
import {parseIndex,audioUrls} from '../extension/dash.mjs'
import {Ahead,slotAt} from '../extension/ahead.mjs'

function makeIndex(version){
  const init=Buffer.alloc(32)
  init.writeUInt32BE(32)
  init.write('moov',4)
  init.write('soun',8)
  init.write('mp4a',12)
  const pos=version?40:32
  const sidx=Buffer.alloc(pos+24)
  sidx.writeUInt32BE(sidx.length)
  sidx.write('sidx',4)
  sidx[8]=version
  sidx.writeUInt32BE(48000,16)
  sidx.writeUInt32BE(17,pos-8)
  sidx.writeUInt16BE(2,pos-2)
  sidx.writeUInt32BE(8192,pos)
  sidx.writeUInt32BE(240000,pos+4)
  sidx.writeUInt32BE(4096,pos+12)
  sidx.writeUInt32BE(96000,pos+16)
  return Buffer.concat([init,sidx])
}
test('解析 SIDX v0/v1，使用真实时间基和相对偏移',()=>{
  for(const version of [0,1]){
    const bytes=makeIndex(version)
    assert.ok(parseIndex(bytes.subarray(0,50)).need)
    const {parts,duration}=parseIndex(bytes)
    assert.equal(duration,7)
    assert.deepEqual(parts[1],{start:5,end:7,offset:bytes.length+17+8192,length:4096})
    bytes[bytes.length-24]=128
    assert.throws(()=>parseIndex(bytes))
  }
})
test('排除加密音频、无关域名、非 HTTPS 与视频轨',()=>{
  const bytes=makeIndex(1)
  bytes.write('pssh',16)
  assert.throws(()=>parseIndex(bytes))
  const url='https://upos-sz-test.bilivideo.com/audio/4-1-30216.m4s?a=1'
  const entries=[url,url.replace('30216','30011'),url.replace('https','http'),url.replace('.com/','.com.example/'),url]
  assert.deepEqual(audioUrls(entries.map(name=>({name}))),[url])
})
function setup(timing='sync'){
  const video={currentTime:2,paused:false,seeking:false,playbackRate:1,isConnected:true,
    pause(){this.paused=true},async play(){this.paused=false}}
  const calls=[]
  const track={duration:99,cuts:new Map(),clip(id,signal){
    calls.push({id,signal})
    return new Promise(()=>{})
  }}
  const shown=[]
  const a=new Ahead({video,track,life:new AbortController(),cfg:{timing},message(){},render(row){shown.push(row?.target)}})
  return {a,track,video,calls,shown}
}
test('按停顿修正切点，倍速时仍根据原视频时钟逐句显示',()=>{
  const {a,track,video,shown}=setup()
  track.cuts.set(8,8.5*16000)
  track.cuts.set(16,15.5*16000)
  assert.equal(slotAt(track,8.2),0)
  assert.equal(slotAt(track,15.8),2)
  a.done.set(0,{end:8.5,rows:[{start:2,end:3,target:'甲'},{start:3,end:4,target:'乙'}]})
  a.tick('start')
  assert.equal(video.paused,false)
  video.playbackRate=2
  a.tick('ratechange')
  video.currentTime=3
  a.tick()
  video.currentTime=4
  a.tick()
  assert.deepEqual(shown,['甲','乙',undefined])
  a.stop()
})
test('启播时仅自己暂停才会恢复，缓存命中时无重复上传',()=>{
  const {a,video,calls}=setup()
  a.tick('start')
  assert.equal(video.paused,true)
  assert.deepEqual(calls.map(c=>c.id),[0,1])
  a.done.set(0,{end:8,rows:[]})
  a.tick()
  assert.equal(video.paused,false)
  video.pause()
  a.tick('pause')
  a.tick('seeking')
  a.tick('seeked')
  assert.equal(video.paused,true)
  assert.equal(calls.length,2)
  a.stop()
  assert.equal(video.paused,true)
})
test('跳转取消旧任务，等待超时释放，停止时取消所有预读',()=>{
  const {a,video,calls}=setup()
  a.tick('start')
  video.currentTime=66
  a.tick('seeking')
  a.tick('seeked')
  assert.ok(calls[0].signal.aborted && calls[1].signal.aborted)
  assert.equal(calls[2].id,8)
  a.releaseBy=0
  a.tick()
  assert.equal(video.paused,false)
  a.stop()
  assert.ok(calls.every(c=>c.signal.aborted))
})
test('不间断模式不暂停，预读完成的后文不会抢先显示',()=>{
  const {a,video,shown}=setup('continuous')
  a.done.set(1,{end:16,rows:[{start:8,end:10,target:'未来'}]})
  a.tick('start')
  assert.equal(video.paused,false)
  assert.ok(!shown.includes('未来'))
  assert.equal(a.status().ahead,0)
  video.currentTime=9
  a.tick()
  assert.equal(shown.at(-1),'未来')
  a.stop()
})
test('译文行数变化保留逐句时间轴，已过期句子不会重新显示',async()=>{
  const {a,track,shown,video}=setup('continuous')
  track.clip=async()=>({frames:[new Float32Array(320)],start:0,end:8,duration:8,rate:1})
  a.api={recognize:async()=>({segs:[{st:0,et:2,zh:'a',tgt:'甲'},{st:3,et:5,zh:'b',tgt:'乙'}]}),translate:async()=>'甲乙'}
  a.store=()=>{}
  await a.process(0,a.life.signal)
  assert.equal(a.done.get(0).rows.length,2)
  video.currentTime=5.5
  a.cooldown=Infinity
  a.tick()
  assert.equal(shown.at(-1),undefined)
  a.stop()
})
