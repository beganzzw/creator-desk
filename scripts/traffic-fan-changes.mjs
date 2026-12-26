// Only observed daily counts cross the browser boundary. A period total is never a daily value.
export function dailyChanges(platform, account, source, capturedAt, items) {
  const day = new Date(Date.parse(capturedAt) + 28800000).toISOString().slice(0,10)
  const result = new Map()
  for (const {date,gained,lost,net} of items) {
    if (!/^20\d\d-\d\d-\d\d$/.test(date) || date > day || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date || result.has(date)) return []
    if (![gained,lost].every(n=>Number.isSafeInteger(n) && n>=0) || (net!=null && !Number.isSafeInteger(net))) continue
    result.set(date,{platform,account,date,gained,lost,net:net ?? gained-lost,source,capturedAt})
  }
  return [...result.values()]
}

// Join on native dates, not list positions. Ignore omitted fields and incomplete pairs.
export function pairDays(gains,losses) {
  const map = new Map()
  for (const [key,rows] of [['gained',gains],['lost',losses]]) {
    if (!Array.isArray(rows)) return []
    for (const item of rows) {
      if (!item || item.set_count===false || item.set_date===false) continue
      const stamp = item.date ?? item.date_key * 1000
      if (!Number.isSafeInteger(stamp) || stamp<1e12 || stamp>Date.now()) continue
      const date = new Date(stamp+28800000).toISOString().slice(0,10)
      const row = map.get(date) ?? {date}
      if (Object.hasOwn(row,key)) return []
      row[key] = item.count ?? item.total_inc
      map.set(date,row)
    }
  }
  return [...map.values()]
}

async function graph({account,accountId}) {
  if (location.origin!=='https://member.bilibili.com') return null
  const read = async path => {
    const r = await fetch(path,{credentials:'include',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(6000)})
    const json = r.ok && await r.json()
    return json.code===0 ? json.data : null
  }
  const readSeries = async type => {
    const data = await read('/x/web/data/v2/fans/stat/graph?type='+type+'&period=0')
    return data?.data_tendency?.[type]?.map(({date_key,total_inc})=>({date_key,total_inc}))
  }
  const rows = await Promise.all(['follow','unfollow'].map(readSeries))
  const user = await read('https://api.bilibili.com/x/web-interface/nav')
  if (!user?.isLogin || user.uname!==account || String(user.mid)!==accountId) return null
  return rows
}

function table({platform,account}) {
  const wx=platform==='wechat'
  if (location.origin+location.pathname!==(wx?'https://mp.weixin.qq.com/misc/useranalysis':'https://channels.weixin.qq.com/platform/statistic/follower')) return null
  if (wx && document.querySelector('.mp_account_box .acount_box-nickname')?.innerText.trim()!==account) return null
  const roots=wx?[document]:[...document.querySelectorAll('wujie-app')].map(el=>el.shadowRoot).filter(Boolean)
  const headers=wx?'时间|新增关注|取消关注|净增关注|累计关注':'时间|净增关注|新增关注|取消关注|关注者总数'
  const cells=r=>[...r.cells].map(c=>c.innerText.trim())
  const tables=roots.flatMap(root=>[...root.querySelectorAll('table')]).filter(t=>t.rows.length>1 && t.getClientRects().length && cells(t.rows[0]).join('|')===headers)
  if (tables.length!==1) return null
  const number=s=>/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(s)?Number(s.replaceAll(',','')):null
  return [...tables[0].rows].slice(1).map(r=>{
    const [date,a,b,c]=cells(r)
    return {date:date.replaceAll('/','-'),gained:number(wx?a:b),lost:number(wx?b:c),net:number(wx?c:a)}
  })
}

function douyinDay(select) {
  if (location.origin+location.pathname!=='https://creator.douyin.com/creator-micro/data-center/operation') return null
  const titles=[...document.querySelectorAll('div')].filter(n=>n.innerText==='粉丝数据' && n.getClientRects().length)
  const root=titles.length===1 && titles[0].parentElement.parentElement.parentElement
  if (!root || !root.innerText.includes('脱粉量')) return null
  const options=[...root.querySelectorAll('label')].filter(n=>n.innerText.trim()==='昨天' && n.querySelector('input[type=radio]'))
  if (options.length!==1) return null
  if (select) { options[0].click(); return true }
  if (!options[0].querySelector('input').checked) return null
  const text=root.innerText
  const date=/统计周期：(20\d\d-\d\d-\d\d)（/.exec(text)?.[1]
  if (!date) return null
  const value=label=>{
    const n=text.split('\n'), i=n.indexOf(label), s=n[i+1]
    return i>=0 && /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(s)?Number(s.replaceAll(',','')):null
  }
  return [{date,gained:value('吸粉量'),lost:value('脱粉量'),net:value('粉丝净增')}]
}

export async function readFanChanges(page,platform,follower) {
  const {account,accountId}=follower
  const wait=async (fn,arg)=>{
    for(let i=0;i<20;i++) {
      const result=await page.evaluate(fn,arg)
      if(result) return result
      await new Promise(resolve=>setTimeout(resolve,300))
    }
  }
  let items, source
  if (platform==='bilibili') {
    const series=await page.evaluate(graph,{account,accountId})
    if (!series) return []
    items=pairDays(...series);source='哔哩哔哩 · 粉丝分析 · follow / unfollow'
  } else if (platform==='douyin') {
    await page.goto('https://creator.douyin.com/creator-micro/data-center/operation')
    if (!await wait(douyinDay,true)) return []
    await new Promise(resolve=>setTimeout(resolve,850))
    items=await wait(douyinDay,false)
    const {readApi}=await import('./traffic-domestic.mjs')
    const id=await page.evaluate(readApi,{platform,entry:'https://creator.douyin.com/creator-micro/data-center/operation'})
    if (id?.name!==account || id.id!==accountId) return []
    source='抖音创作者中心 · 粉丝数据 · 昨天'
  } else if (platform==='wechat' || platform==='channels') {
    if (platform==='wechat') {
      if (!await page.evaluate(()=>{
        const a=[...document.links].find(n=>n.origin==='https://mp.weixin.qq.com' && n.pathname==='/misc/useranalysis' && n.textContent.trim()==='用户分析')
        if (!a) return false
        location.assign(a.href);return true
      })) return []
      await new Promise(resolve=>setTimeout(resolve,900))
    } else await page.goto('https://channels.weixin.qq.com/platform/statistic/follower')
    items=await wait(table,{platform,account})
    if (platform==='channels' && !await page.evaluate(async ({account,accountId})=>{
      if (location.origin!=='https://channels.weixin.qq.com') return false
      const r=await fetch('/cgi-bin/mmfinderassistant-bin/auth/auth_data',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:'{}',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(6000)})
      const body=r.ok && await r.json(), user=body.errCode===0 && body.data?.finderUser
      return user?.nickname===account && user.uniqId===accountId
    },{account,accountId})) return []
    source=platform==='wechat'?'公众号 · 用户增长 · 详细数据表格':'视频号 · 关注者数据 · 增长详情'
  } else return []
  return dailyChanges(platform,account,source,new Date().toISOString(),items??[])
}
