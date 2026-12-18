// Injected only into the isolated offline test copy.
const log=JSON.parse(localStorage.getItem('log') || '{"opened":[],"requests":[]}')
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
    localStorage.setItem('log',JSON.stringify(log))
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
    localStorage.setItem('log',JSON.stringify(log))
    // Keep P3 in flight until the test has closed the original video tab.
    while(current===3 && !localStorage.getItem('proceed'))
      await new Promise(resolve=>setTimeout(resolve,100))
    await new Promise(resolve=>setTimeout(resolve,800))
    return Response.json({job_id:'mock-'+current})
  }
  if(u.pathname.endsWith('/result')) return Response.json({status:'done',
    echo:{ok:true,zh:'Lesson '+current,text:'课程 '+current}})
  if(u.pathname.endsWith('/completions')) return Response.json({choices:[{message:{content:'课程 '+current}}]})
  throw Error('unexpected URL')
}
