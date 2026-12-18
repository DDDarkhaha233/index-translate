// Keep a short lead-in. Prefer breaks in speech, cap continuous music/speech.
export class Segmenter {
  constructor(emit) {
    this.emit = emit
    this.reset()
  }
  reset() {
    this.frames = []
    this.quiet = 0
    this.voiced = 0
  }
  add(frame) {
    let energy = 0
    for(const x of frame) energy += x*x
    const loud = energy/frame.length > 0.003**2
    this.frames.push(frame)
    if(loud){
      this.voiced++
      this.quiet = 0
    } else if(!this.voiced) {
      if(this.frames.length>8) this.frames.shift()
      return
    } else this.quiet++
    const n = this.frames.length
    if(n>=260 || this.quiet>=35 || (n>=128 && this.quiet>=12) || (n>=205 && this.quiet>=5)) this.flush()
  }
  flush(){
    if(this.voiced>=9) this.emit(this.frames)
    this.reset()
  }
}
export function wav(frames){
  const bytes = new ArrayBuffer(44 + frames.length*640)
  const view = new DataView(bytes)
  const str = (i,v)=>[...v].forEach((c,j)=>view.setUint8(i+j,c.charCodeAt(0)))
  const u32 = (i,v)=>view.setUint32(i,v,true)
  const u16 = (i,v)=>view.setUint16(i,v,true)
  str(0,'RIFF'); u32(4,bytes.byteLength-8); str(8,'WAVEfmt ')
  u32(16,16); u16(20,1); u16(22,1); u32(24,16000); u32(28,32000)
  u16(32,2); u16(34,16); str(36,'data'); u32(40,bytes.byteLength-44)
  let pos=44
  for(const f of frames) {
    // Average each interval down to 320 samples, including 44.1 kHz inputs.
    for(let i=0;i<320;i++){
      const left=Math.floor(i*f.length/320), right=Math.max(left+1,Math.floor((i+1)*f.length/320))
      let acc=0
      for(let k=left;k<right;k++) acc+=f[k]
      view.setInt16(pos,Math.max(-32768,Math.min(32767,acc*32768/(right-left))),true)
      pos+=2
    }
  }
  return new Blob([bytes],{type:'audio/wav'})
}
