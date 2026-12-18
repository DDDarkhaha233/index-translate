// Plain ZIP (store method). Standard unzip tools can extract each UTF-8 SRT.
// Accept only the exact layout we write. No paths, compression, or extra files.
const table=Uint32Array.from({length:256},(_,n)=>{
  for(let i=0;i<8;i++) n=n&1 ? 0xedb88320^(n>>>1) : n>>>1
  return n
})
function crc32(bytes){
  let crc=-1
  for(const b of bytes) crc=table[(crc^b)&255]^(crc>>>8)
  return (crc^-1)>>>0
}
function record(size){
  const bytes=new Uint8Array(size),view=new DataView(bytes.buffer)
  return {bytes,u16:(p,n)=>view.setUint16(p,n,true),u32:(p,n)=>view.setUint32(p,n,true)}
}
const maxSize=128*1024*1024
function checkSize(size){
  if(size>maxSize) throw Error('单次最多 128 MB，请分批选择字幕。')
}
export function zipParts(entries){
  if(!entries.length || entries.length>65535) throw Error('请选择要导出的分集。')
  const local=[],central=[]
  let offset=0,dirSize=0
  for(const {name,bytes} of entries){
    if(!/^(?:BV[\w-]+|av\d+)-P\d+\.srt$/.test(name) || name.length>255) throw Error('字幕文件名无效。')
    const filename=new TextEncoder().encode(name)
    const file=record(30+filename.length)
    file.u32(0,0x04034b50)
    file.u16(4,20)
    file.u16(6,0x800)
    file.u16(12,33) // 1980-01-01, no machine or user metadata
    file.u32(14,crc32(bytes))
    file.u32(18,bytes.length)
    file.u32(22,bytes.length)
    file.u16(26,filename.length)
    file.bytes.set(filename,30)
    const entry=record(46+filename.length)
    entry.u32(0,0x02014b50)
    entry.u16(4,20)
    entry.bytes.set(file.bytes.subarray(4,30),6)
    entry.u32(42,offset)
    entry.bytes.set(filename,46)
    local.push(file.bytes,bytes)
    central.push(entry.bytes)
    offset+=file.bytes.length+bytes.length
    dirSize+=entry.bytes.length
    checkSize(offset+dirSize+22)
  }
  const end=record(22)
  end.u32(0,0x06054b50)
  end.u16(8,entries.length)
  end.u16(10,entries.length)
  end.u32(12,dirSize)
  end.u32(16,offset)
  return new Blob([...local,...central,end.bytes],{type:'application/zip'})
}

function check(ok){
  if(!ok) throw Error('请使用听译导出的原始 ZIP，或解压后选择分集 SRT 文件。')
}
async function unpack(file){
  const buf=await file.arrayBuffer(),view=new DataView(buf),bytes=new Uint8Array(buf)
  const u16=p=>view.getUint16(p,true),u32=p=>view.getUint32(p,true)
  const end=bytes.length-22
  check(end>0 && u32(end)===0x06054b50 && !u32(end+4) && !u16(end+20))
  let dir=u32(end+16),p=0
  const count=u16(end+10),start=dir
  check(count && count===u16(end+8) && dir+u32(end+12)===end)
  const files=[]
  for(let i=0;i<count;i++){
    check(p+30<=start && dir+46<=end && u32(p)===0x04034b50 && u32(dir)===0x02014b50)
    const n=u16(p+26),size=u32(p+18),body=p+30+n
    check(n<=255 && size<=5*1024*1024 && body+size<=start && dir+46+n<=end)
    check(u16(p+6)===0x800 && !u16(p+8) && size===u32(p+22) && !u16(p+28))
    check(!u32(dir+32) && u32(dir+42)===p)
    check(bytes.subarray(p+4,p+30).every((v,j)=>v===bytes[dir+6+j]))
    const name=bytes.subarray(p+30,body)
    check(name.every((v,j)=>v===bytes[dir+46+j]))
    const data=bytes.subarray(body,body+size)
    check(crc32(data)===u32(p+14))
    const label=new TextDecoder().decode(name)
    check(/^(?:BV[\w-]+|av\d+)-P\d+\.srt$/.test(label))
    files.push(new File([data],label))
    p=body+size
    dir+=46+n
  }
  check(p===start && dir===end)
  return files
}
export async function subtitleFiles(files){
  checkSize(files.reduce((sum,f)=>sum+f.size,0))
  if(files.length===1 && /\.zip$/i.test(files[0].name)) return unpack(files[0])
  if(!files.length || files.some(f=>!f.name.toLowerCase().endsWith('.srt')))
    throw Error('请选择一个 ZIP 或多个分集 SRT 文件。')
  return files
}
