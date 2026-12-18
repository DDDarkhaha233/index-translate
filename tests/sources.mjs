import test from 'node:test'
import assert from 'node:assert/strict'
import {partFromUrl,partCid,audioUrls,sourcesFor,candidates} from '../extension/sources.mjs'

const link='https://www.bilibili.com/video/BV1kT4y1w7sF/?p=4'
const cid='284273962'
const file=(host,id=cid,quality=30216)=>'https://'+host+'.bilivideo.com/path/'+id+'-1-'+quality+'.m4s'
const good=file('one')
const backup=file('two')
const audio={codecs:'mp4a.40.2',mimeType:'audio/mp4',baseUrl:good,backupUrl:[backup]}
const pages=[{page:1,cid:896072857},{page:4,cid:284273962}]
test('按分集序号核对 CID，忽略起播位置和跟踪参数',()=>{
  assert.deepEqual(partFromUrl(link+'&t=17&spm_id_from=test'),{key:{bvid:'BV1kT4y1w7sF'},p:4})
  assert.equal(partCid(pages,4),cid)
  assert.equal(partCid(pages,3),null)
  assert.deepEqual(partFromUrl('https://www.bilibili.com/video/av1234/'),{key:{aid:'1234'},p:1})
  assert.equal(partFromUrl(link.replace('p=4','p=-5')),null)
  assert.equal(partFromUrl(link.replace('.com/','.com.invalid/')),null)
})
test('过滤上一集遗留的分片与同集视频轨',()=>{
  const entries=[good,file('video',cid,100022),file('one','896072857')].map(name=>({name}))
  assert.deepEqual(audioUrls(entries,cid),[good])
})
test('主备音频地址去重，拒绝非本站、跨分集、加密和非 AAC 轨',()=>{
  const secondary=file('three',cid,30280)
  const tracks=[{...audio,backupUrl:[good,backup,file('old','896072857'),good.replace('.com/','.com.test/')]},
    {codecs:'mp4a.40.2',mime_type:'audio/mp4',base_url:secondary,backup_url:[backup]},
    {...audio,codecs:'avc1',baseUrl:file('bad')},{...audio,drm:true,baseUrl:file('bad')}]
  assert.deepEqual(sourcesFor({dash:{audio:tracks}},cid),[good,backup,secondary])
  assert.deepEqual(sourcesFor({is_drm:true,dash:{audio:tracks}},cid),[])
})
test('请求记录缺失时通过当前分集查询主备音频，不转发页面查询参数和凭据',async t=>{
  const requests=[]
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.equal(opts.credentials,'omit')
    requests.push(new URL(url))
    return Response.json({code:0,data:requests.length===1?pages:{dash:{audio:[audio]}}})
  })
  const sources=await candidates(link+'&unrelated=ignored',[],new AbortController().signal)
  assert.equal(sources.cid,cid)
  assert.deepEqual(sources.urls,[])
  assert.equal(requests.length,1)
  assert.deepEqual(await sources.alternatives(),[good,backup])
  assert.equal(requests[1].searchParams.get('cid'),cid)
  assert.ok(requests.every(u=>u.hostname==='api.bilibili.com' && !u.searchParams.has('unrelated')))
})
test('分集接口不可用时仍能采用单个已观察到的音轨',async t=>{
  t.mock.method(globalThis,'fetch',async()=>{throw Error('offline')})
  const single=await candidates(link,[{name:good}],new AbortController().signal)
  assert.deepEqual(single.urls,[good])
  const multiple=await candidates(link,[{name:good},{name:file('old','896072857')}],new AbortController().signal)
  assert.deepEqual(multiple.urls,[])
})
