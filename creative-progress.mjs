import {createHash} from 'node:crypto'
import {lstat,open} from 'node:fs/promises'
import {join,relative,resolve,sep} from 'node:path'

const hash=value=>createHash('sha256').update(value).digest('hex')
const digest=/^[a-f0-9]{64}$/
const names={opening_region_ink:'开场画面',thumbnail_readability:'缩略可读性',motion_word_cues:'动作与词点',actual_layout_bounds:'画面遮挡',outro_speech_and_picture:'片尾音画'}
const normalized=s=>s.normalize('NFKC').replace(/[，。？！、；：‘’“”《》,?!;\s]/gu,'')
const stable=(a,b)=>a.dev===b.dev && a.ino===b.ino && a.size===b.size && a.mtimeNs===b.mtimeNs && a.ctimeNs===b.ctimeNs

// Only inspect fixed files beneath a verified binding. Never follow a path from a QA report.
async function stat(root,relative) {
  let path=root
  for(const part of relative.split('/')) {
    if(!part || part==='.' || part==='..' || /[\\:\x00-\x1f]/.test(part)) throw Error('unsafe')
    path=join(path,part)
    let s
    try {s=await lstat(path,{bigint:true})} catch(e){if(e.code==='ENOENT') return null;throw e}
    if(s.isSymbolicLink()) throw Error('link')
    if(s.isFile() && path===join(root,relative)) return s
    if(!s.isDirectory()) throw Error('invalid')
  }
  throw Error('not_file')
}
function scan(root,tracked) {
  const observations=new Map()
  async function inspect(path,mode='exists') {
    const before=await stat(root,path)
    observations.set(path,before)
    if(tracked && before) {
      const label=path.includes('/白板/episodes/')?'工程/'+path.split('/').at(-1):path.includes('/白板/build/')?'制作/'+path.split('/work/').at(-1):'交付/'+path.split('/').at(-1)
      tracked[label]=hash([before.dev,before.ino,before.size,before.mtimeNs,before.ctimeNs].join(':'))
    }
    if(!before?.size) return null
    if(mode==='exists') return true
    if(before.size>(mode==='json'?4194304n:2147483648n)) throw Error('limit')
    const file=await open(join(root,path),'r')
    try {
      if(!stable(before,await file.stat({bigint:true}))) throw Error('changed')
      if(mode==='json') {
        const bytes=await file.readFile()
        return {data:JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,'')),sha:hash(bytes)}
      }
      const sum=createHash('sha256')
      for await(const chunk of file.createReadStream({autoClose:false,end:Number(before.size)-1,highWaterMark:1024*1024})) sum.update(chunk)
      return sum.digest('hex')
    } finally {await file.close()}
  }
  async function finish() {
    for(const [path,before] of observations) {
      const after=await stat(root,path)
      if(before ? !after || !stable(before,after) : after) throw Error('changed')
    }
    return hash(JSON.stringify([...observations],(_,v)=>typeof v==='bigint'?String(v):v && typeof v==='object' && 'mtimeNs' in v?[v.dev,v.ino,v.size,v.mtimeNs,v.ctimeNs]:v)).slice(0,20)
  }
  return {inspect,finish}
}
const strings=a=>Array.isArray(a)&&a.length>0&&a.every(s=>typeof s==='string'&&s.trim())
const episodeOK=(data,n)=>data?.episode==null || Number(data.episode)===n
const unavailable={scope:'master',state:'unknown',steps:[],next:'工程证据无法完整读取，先核对文件与版本。'}

export async function productionProgress(root,c,mainFile,tracked) {
  if(c.status==='unconfigured') return null
  if(c.status!=='matched' || !c.project) return {...unavailable,next:'先确认本期工程归属，不按期号续做。'}
  try {
    const {inspect,finish}=scan(root,tracked)
    const episode=c.project.split('/').at(-1),n=Number(episode.split('-')[0])
    const work=`ai知识大赏/白板/build/${episode}/work`,pack=c.delivery && `${c.delivery}/发布包`
    const steps=[]
    const step=(name,value)=>steps.push({name,value})
    if(tracked) {
      for(const name of ['board.js','scenes.js','旁白稿.md','审定旁白与边界.md','画面与旁白方案.md','README.md','选题.md','语气谱.json','facts.md','实测.md','board_xhs.js','旁白_小红书.json']) await inspect(`${c.project}/${name}`)
      for(const name of ['audio/mix.wav','audio/mix.f32','audio/混音.f32','audio/dry.wav','audio/voice.f32','audio/字幕.srt','render/render.cjs','render/make.cjs','render/stage.js','qa-config.json']) await inspect(`${work}/${name}`)
      if(pack) for(const name of ['字幕.srt','发布.md','cover_16x9.png','cover_3x4.png','cover_4x3.png']) await inspect(`${pack}/${name}`)
    }
    const source=(await inspect(`${c.project}/旁白.json`,'json'))?.data
    const script=Array.isArray(source?.scenes)&&source.scenes.length>0&&source.scenes.every(s=>strings(s?.lines))&&episodeOK(source,n)
    const legacyScript=!source && (await inspect(`${c.project}/旁白稿.md`) || await inspect(`${c.project}/审定旁白与边界.md`) || await inspect(`${c.project}/画面与旁白方案.md`))
    step('工程旁白',script?`${source.scenes.length} 场`:source?'格式或期号待核对':legacyScript?'有旁白文档':'未检出')
    let mix=false
    for(const name of ['mix.wav','mix.f32','混音.f32']) if(await inspect(`${work}/audio/${name}`)) {mix=true;break}
    step('混音',mix?'有文件':'未检出')
    const timing=await inspect(`${work}/audio/timing.json`,'json'),t=timing?.data
    const valid=Array.isArray(t?.captions)&&t.captions.length>0 && episodeOK(t,n) && t.captions.every(x=>typeof x?.text==='string'&&x.text.trim()&&Number.isFinite(x.start)&&x.start>=0&&Number.isFinite(x.end)&&x.end>x.start)
    const aligned=valid&&script&&normalized(source.scenes.flatMap(s=>s.lines).join(''))===normalized(t.captions.map(x=>x.text).join(''))
    step('时间轴',!timing?'未检出':!valid?'格式或期号待核对':!script?`${t.captions.length} 条字幕`:aligned?'字幕文字与旁白一致':'字幕文字与旁白不同')
    let difference=null
    if(valid && script && !aligned) {
      const captions=normalized(t.captions.map(x=>x.text).join(''))
      let start=0
      for(const [index,scene] of source.scenes.entries()) {
        const text=normalized(scene.lines.join(''))
        if(!captions.startsWith(text,start)) {difference=index+1;break}
        start+=text.length
      }
      difference??=source.scenes.length
    }
    const board=await inspect(`${c.project}/board.js`) || await inspect(`${c.project}/scenes.js`) || await inspect(`${work}/render/stage.js`) || await inspect(`${work}/render/make.cjs`)
    step('画面工程',board?'有代码':'未检出')
    const manifest=pack && (await inspect(`${pack}/发布.json`,'json'))?.data
    const recorded=manifest?.video
    const file=pack && typeof recorded==='string' ? relative(join(root,pack),resolve(root,pack,recorded)) : null
    const declared=typeof file==='string' && /^[\p{L}\p{N}_· -]{1,180}\.mp4$/iu.test(file) && episodeOK(manifest,n)
    const linked=mainFile && c.delivery && relative(root,mainFile).split(sep).join('/')
    const linkedHere=linked && linked.startsWith(c.delivery+'/') && /\.mp4$/i.test(linked)
    const main=declared?`${pack}/${file}`:!manifest && linkedHere?linked:null
    const video=main && (!mainFile || linked===main) && await inspect(main)
    step('交付主片',video?'有文件':manifest&&!declared?'清单待核对':'未检出')
    const report=pack && (await inspect(`${pack}/验收/report.json`,'json'))?.data
    const oldReport=pack && !report && await inspect(`${pack}/发布包验收.json`)
    let state='incomplete',next='核对旁白与风格，再继续制作。',pending=[],skipped=0
    if(video) {
      state='unverified';next='核对主片和配套时间轴，补齐当前版本验收记录。'
    } else if(manifest || mainFile) next='先核对主片清单与作品绑定。'
    else if(script) next=!mix?'核对配音与混音。':!aligned?'核对字幕与旁白，再对齐时间轴。':!board?'核对分镜和画面工程。':'核对渲染结果与主片交付清单。'
    if(report) {
      const v=report.inputs?.video?.sha256,a=report.inputs?.timing?.sha256,checks=report.checks
      const supported=report.schemaVersion===1 && digest.test(v) && digest.test(a) && Array.isArray(checks) && checks.length>0 && checks.length<=200 && checks.every(x=>['pass','fail','needs_review','skipped'].includes(x?.status))
      if(!supported) {state='unknown';next='核对主片验收报告格式。'}
      else if(!video || await inspect(main,'hash')!==v || manifest.videoSha256 && manifest.videoSha256!==v) {
        state='stale';next='主片缺失或与验收报告不一致，先核对交付版本。'
      } else if(!valid || a!==timing.sha) {
        state='stale';next='主片匹配，但工程时间轴与验收输入不一致，先核对版本。'
      } else if(checks.some(x=>x.status==='fail') || report.machineChecksPassed===false || report.overall==='fail') {
        state='failed';next='处理主片机器检查失败项，再重新验收。'
      } else if(report.machineChecksPassed!==true || !checks.some(x=>x.status==='pass') || !['pass','needs_review'].includes(report.overall)) {
        state='unknown';next='核对机器检查结论。'
      } else {
        pending=checks.filter(x=>x.status==='needs_review').map(x=>Object.hasOwn(names,x.id)?names[x.id]:'其他人工复核')
        skipped=checks.filter(x=>x.status==='skipped').length
        state='machine_passed'
        next=pending.length?'按报告逐项人工复核，完整试听并在手机实看。':'核对人工验收记录与交付版本。'
      }
    }
    const qa={machine_passed:'机器检查通过',stale:'版本不匹配',failed:'机器检查失败',unknown:'报告待核对'}[state]
    step('主片验收',qa || (oldReport?'旧版记录待核对':'未核实'))
    if(difference && !['stale','failed','unknown'].includes(state)) next=`先核对第 ${difference} 场旁白与字幕的文字差异。`
    const evidenceKey=await finish()
    return {scope:'master',state,steps,next,difference,pending:pending.slice(0,10),pendingCount:pending.length,skipped,evidenceKey}
  } catch {return unavailable}
}
