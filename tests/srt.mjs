import {test} from 'node:test'
import assert from 'node:assert/strict'
import {parseSrt,readSrt} from '../extension/srt.mjs'
import {srt} from '../extension/common.mjs'
import {subtitleAt} from '../extension/cues.mjs'

const sample='1\r\n00:00:00,700 --> 00:00:01,140\r\n测试\r\n'
test('SRT 支持 UTF-8、BOM、UTF-16、GBK，拒绝超限或非字幕文件',async()=>{
  for(const data of ['\ufeff'+sample,Buffer.from('\ufeff'+sample,'utf16le'),
    Buffer.concat([Buffer.from(sample.split('测试')[0]),Buffer.from([0xb2,0xe2,0xca,0xd4])])]){
    const rows=parseSrt(await readSrt(new File([data],'字幕.SRT')))
    assert.deepEqual(rows,[{start:.7,end:1.14,target:'测试',source:'测试'}])
  }
  await assert.rejects(readSrt(new File([sample],'bad.txt')),/srt/)
  await assert.rejects(readSrt({name:'huge.srt',size:5242881}),/5 MB/)
})
test('双语按译文在上、原文在下往返，单行不重复，各模式都可用',()=>{
  const rows=parseSrt('\ufeff'+sample+'\r\n00:00:03.1 --> 00:00:05,02\n<i>译文</i>\nOriginal\nmore\n')
  assert.deepEqual(rows[1],{start:3.1,end:5.02,target:'译文',source:'Original\nmore'})
  assert.deepEqual(parseSrt(srt(rows,'both')),rows)
  for(const mode of ['source','target','both']) assert.equal(srt(rows,mode).split('测试').length,2)
})
test('时间码无效、部分损坏、空文件、空字幕均拒绝整次导入',()=>{
  for(const bad of ['','1\nhello','1\n00:00:04,000 --> 00:00:01,000\nbad',
    sample+'\n2\n00:00:60,000 --> 00:02:00,000\nbad',sample+'\n2\n00:01:00,000 --> 00:02:00,000\n']){
    assert.throws(()=>parseSrt(bad))
  }
})
test('乱序、重叠、空档、结束边界和向后跳转按时间匹配',()=>{
  const at=subtitleAt(parseSrt('00:00:04,000 --> 00:00:06,000\nb\n\n00:00:01,000 --> 00:00:09,000\na'))
  assert.deepEqual(at(5).map(r=>r.source),['a','b'])
  assert.deepEqual(at(6).map(r=>r.source),['a'])
  assert.deepEqual(at(9),[])
  assert.deepEqual(at(.99),[])
  assert.equal(at(1)[0].target,'a')
})
