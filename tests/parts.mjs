import {test} from 'node:test'
import assert from 'node:assert/strict'
import {defaults} from '../extension/common.mjs'
import {seriesOf,variantKey} from '../extension/cache.mjs'
import {groupParts,srtEntry,partName,readParts} from '../extension/parts.mjs'
import {zipParts,subtitleFiles} from '../extension/archive.mjs'

const series='BVtest'
const rows=[{start:.5,end:1.5,source:'Lesson',target:'课程'}]
const block={video:'BVtest/p10',id:0,start:0,end:8,duration:8,rows,variant:variantKey(defaults),engine:'Index-Translate',updated:1}
test('按视频隔离、分集数字排序，排除静音及相似编号，区分来源和缓存完整度',()=>{
  assert.equal(seriesOf('bangumi/ep123'),null)
  assert.equal(seriesOf('av123/p2'),'av123')
  const parts=groupParts(series,[block,{...block,video:'BVtest2/p1'},{...block,video:'BVtest/p1',rows:[]},
    {...block,video:'BVtest/p2',duration:60},{...block,video:'BVtest/p3',id:'capture-0'},
    {...block,variant:'v1:en:ja:9B'},{video:block.video,variant:'srt:v1',id:'srt',rows}],defaults)
  assert.deepEqual(parts.map(p=>p.number),[2,3,10])
  assert.deepEqual(parts.map(p=>p.choices[0].status),['部分缓存','实时采集','已导入'])
  assert.deepEqual(parts[2].choices.map(c=>c.label),['本地 SRT','自动→中文 · 35B','英语→日语 · 9B'])
  assert.equal(parts[2].choices[1].status,'整片缓存')
})
test('ZIP 仅含按分集命名的 SRT，双语及单语均能跨设备往返',async()=>{
  const entries=['both','source','target'].map((mode,i)=>srtEntry('av42/p'+(i+1),rows,mode))
  const files=await subtitleFiles([new File([zipParts(entries)],'字幕.zip')])
  assert.deepEqual(files.map(f=>f.name),['av42-P001.srt','av42-P002.srt','av42-P003.srt'])
  const parts=await readParts('av42',files,new Set(['av42/p2']))
  assert.deepEqual(parts[0].rows,rows)
  assert.equal(parts[1].rows[0].target,'Lesson')
  assert.equal(parts[2].rows[0].source,'课程')
  assert.deepEqual(parts.map(p=>p.replace),[false,true,false])
})
test('混入其他视频、重复分集、损坏文件或非本插件结构时不导入',async()=>{
  const entry=srtEntry('BVtest/p1',rows,'both')
  const srt=new File([entry.bytes],entry.name)
  await assert.rejects(readParts('av42',[srt],new Set()),/编号/)
  await assert.rejects(readParts(series,[srt,srt],new Set()),/重复/)
  await assert.rejects(readParts(series,[srt,new File(['x'],partName('BVtest/p3'))],new Set()),/P3/)
  const zip=new Uint8Array(await zipParts([entry]).arrayBuffer())
  zip[30+entry.name.length+1]^=1
  for(const data of [zip,zip.slice(0,-6),new Uint8Array(0)]){
    await assert.rejects(subtitleFiles([new File([data],'test.zip')]),/ZIP/)
  }
  assert.throws(()=>zipParts([{...entry,name:'../BVtest-P01.srt'}]),/文件名/)
  await assert.rejects(subtitleFiles([{size:129*1024*1024}]),/128 MB/)
})
