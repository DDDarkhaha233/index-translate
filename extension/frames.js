// Mix to mono and send 20 ms blocks. The playback path stays at the native rate.
class Frames extends AudioWorkletProcessor {
  constructor(){
    super()
    this.frame = new Float32Array(Math.round(sampleRate/50))
    this.i = 0
  }
  process([input]){
    if (!input.length) return true
    for(let i=0;i<input[0].length;i++){
      let sum = 0
      for(const channel of input) sum += channel[i]
      this.frame[this.i++] = sum/input.length
      if(this.i===this.frame.length){
        this.port.postMessage(this.frame)
        this.i = 0
      }
    }
    return true
  }
}
registerProcessor('frames',Frames)
