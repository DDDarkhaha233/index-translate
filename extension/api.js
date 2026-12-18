(()=>{
const host='https://index-translate.bilibili.com'
async function request(path,options) {
  const response = await fetch(host+path,{credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',redirect:'error',...options})
  const data = await response.json().catch(()=>null)
  if(!response.ok || !data || data.ok===false || data.error) {
    const error = new Error(response.status===429 ? '请求频繁，稍后自动恢复' :
      String(data?.error?.message || data?.error || '服务异常 HTTP '+response.status).slice(0,90))
    error.status=response.status
    throw error
  }
  return data
}
async function recognize(blob,cfg,abort) {
  const signal=AbortSignal.any([abort,AbortSignal.timeout(22000)])
  const body=new FormData()
  body.set('file',blob,'clip.wav')
  body.set('src',cfg.src)
  body.set('lang',cfg.target)
  body.set('model','2b')
  body.set('with_ts','1')
  const job=await request('/api/echo/s2tt',{method:'POST',body,signal})
  if(!job.job_id) throw Error('语音服务未返回任务号')
  for(let i=0;;i++){
    await new Promise(resolve=>setTimeout(resolve, i<2 ? 1200 : 2000))
    signal.throwIfAborted()
    let result
    try {
      result=await request('/api/echo/result?job_id='+encodeURIComponent(job.job_id),{signal})
    } catch(e) {
      if(e.status===404 && i<3) continue
      throw e
    }
    if(result.status==='done' && result.echo?.ok) return result.echo
    if(['done','failed','error'].includes(result.status)) throw Error('语音识别失败，请检查音频')
  }
}
async function translate(text,cfg,abort,langs) {
  const format=text.includes('\n') ? '每行是独立的一条字幕，保持行数和顺序，逐行翻译，不要合并或添加编号。' : ''
  const prompt='请将以下'+(langs[cfg.src]||'')+'文本翻译为'+langs[cfg.target]+'，直接输出翻译结果，不要进行任何解释。'+format+'\n\n'+text.trim()
  const data=await request('/v1/chat/completions',{
    method:'POST',headers:{'Content-Type':'application/json'},
    signal:AbortSignal.any([abort,AbortSignal.timeout(8000)]),
    body:JSON.stringify({
      model:'Index-Translate-'+cfg.model,messages:[{role:'user',content:prompt}],
      temperature:0,stream:false,max_tokens:384,chat_template_kwargs:{enable_thinking:false}
    })
  })
  const msg=data.choices?.[0]?.message?.content?.split('</think>').pop().replace(/^<think>/,'').trim()
  if(!msg || data.choices[0].finish_reason==='length') throw Error('翻译未完成')
  return msg
}
globalThis.tingyiAPI={recognize,translate}
})()
