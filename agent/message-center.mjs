const retentionOptions = [0,7,30,90]
const defaults = {retentionDays:0,desktop:false,sound:false,quietStart:'',quietEnd:'',attention:true,failure:true,ready:true,published:true,collection:false}
const status = {prepared:'已备稿',pending:'待安排',planned:'已排期',uploaded:'已上传',queued:'待审核',review:'审核中',approved:'审核通过 · 待上架',listed:'已上架',rejected:'审核退回'}
const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/
export function quiet(p, clock) {
  const {quietStart:a,quietEnd:b} = p
  return !!a && (a < b ? clock >= a && clock < b : clock >= a || clock < b)
}
function aggregate(groups) {
  const batches = new Map(), result = []
  for (const g of groups) {
    if (!g.batch || !g.pending || g.preference !== 'ready') { result.push(g); continue }
    if (!batches.has(g.batch)) { const children=[]; batches.set(g.batch, children); result.push(children) }
    batches.get(g.batch).push(g)
  }
  return result.map(children => {
    if (!Array.isArray(children)) return children
    if (children.length === 1) return children[0]
    const first = children[0]
    return {id:`batch:${first.batch}`,children,title:first.title,category:first.category,at:first.at,pending:true,
      summary:`${children.length} 个平台已完成发布准备，等待确认`, unread:children.some(c=>c.unread),preference:'ready',
      events:children.flatMap(c=>c.events.map(e=>({...e,platform:c.platform}))).sort((a,b)=>b.at.localeCompare(a.at))}
  })
}

// Business state owns pending. Only explicit acknowledgement changes unread.
export function createMessageCenter(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS message_settings(id INTEGER PRIMARY KEY CHECK(id=1), preferences TEXT NOT NULL, initialized INTEGER DEFAULT 0);
    INSERT OR IGNORE INTO message_settings(id,preferences) VALUES (1,'{}');
    CREATE TABLE IF NOT EXISTS message_groups(id TEXT PRIMARY KEY, state_key TEXT NOT NULL, payload TEXT NOT NULL, active INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS message_events(id INTEGER PRIMARY KEY, group_id TEXT NOT NULL, at TEXT NOT NULL, text TEXT NOT NULL,
      unread INTEGER NOT NULL, sticker_id INTEGER UNIQUE, desktop_until INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS message_groups_by_event ON message_events(group_id,id);
    -- Keep both cursors across deletion, including upgrades from the original event table.
    CREATE TABLE IF NOT EXISTS message_cursors(id INTEGER PRIMARY KEY CHECK(id=1), event_id INTEGER NOT NULL, sticker_id INTEGER NOT NULL);
    INSERT OR IGNORE INTO message_cursors VALUES(1,COALESCE((SELECT max(id) FROM message_events),0),COALESCE((SELECT max(sticker_id) FROM message_events),0));
    CREATE TRIGGER IF NOT EXISTS message_advance AFTER INSERT ON message_events BEGIN
      UPDATE message_cursors SET event_id=max(event_id,NEW.id), sticker_id=max(sticker_id,COALESCE(NEW.sticker_id,0));
    END`)
  const settings = db.prepare('SELECT * FROM message_settings')
  const prefs = () => ({...defaults,...JSON.parse(settings.get().preferences)})
  const save = db.prepare(`INSERT INTO message_groups VALUES (?,?,?,1) ON CONFLICT(id) DO UPDATE SET state_key=excluded.state_key,payload=excluded.payload,active=1`)
  const insert = db.prepare(`INSERT INTO message_events(id,group_id,at,text,unread,sticker_id,desktop_until)
    SELECT event_id+1,?,?,?,?,?,? FROM message_cursors`)
  const known = db.prepare('SELECT * FROM message_groups WHERE active=1')
  const release = db.prepare('UPDATE message_groups SET active=0 WHERE id=?')
  const stickers = db.prepare(`SELECT * FROM sticker_reminders WHERE id > (SELECT sticker_id FROM message_cursors) ORDER BY id`)
  const syncRead = db.prepare(`UPDATE message_events SET unread=0,desktop_until=0 WHERE unread=1 AND sticker_id IN (SELECT id FROM sticker_reminders WHERE unread=0)`)
  const allEvents = db.prepare('SELECT id,group_id,at,text,unread,desktop_until FROM message_events ORDER BY id DESC')
  // Empty groups retain the business state key so a refresh cannot recreate cleared events.
  const allGroups = db.prepare('SELECT * FROM message_groups g WHERE EXISTS (SELECT 1 FROM message_events WHERE group_id=g.id)')
  const removeRead = db.prepare(`DELETE FROM message_events WHERE unread=0
    AND (? IS NULL OR datetime(at) < datetime(?, ?))
    AND group_id IN (SELECT id FROM message_groups WHERE active=0 OR json_extract(payload,'$.pending')=0)`)
  function expire(days,now) {
    if (retentionOptions.includes(days) && days && now) removeRead.run(now,now,`-${days} days`)
  }
  function sync(items, now) {
    const first = !settings.get().initialized, p=prefs()
    const current = new Map(known.all().map(g=>[g.id,g]))
    const desktop = p.desktop && !first && !quiet(p,now.slice(11,16))
    function store(item,unread,stickerId=null,text=item.summary) {
      const previous=current.get(item.id)
      const prior = previous && JSON.parse(previous.payload)
      const changed = previous?.state_key !== String(item.key) || (item.pending && !prior?.pending)
      if (!changed) item={...item,at:prior.at}
      const payload=JSON.stringify(item)
      if (previous?.payload !== payload) save.run(item.id,String(item.key),payload)
      current.delete(item.id)
      if (!changed) return
      const alert = desktop && unread && item.notify !== false && p[item.preference] === true
      insert.run(item.id,item.at || now,text,Number(!!unread),stickerId,alert ? Date.now()+120000 : 0)
    }
    for (const item of items) store(item, first ? item.pending : item.notify !== false)
    for (const s of stickers.all()) {
      const summary=status[s.to_status] || s.to_status
      const pending=['approved','rejected'].includes(s.to_status)
      const date=Date.parse(s.checked_at)
      const at=Number.isFinite(date) ? new Date(date+28800000).toISOString().slice(0,19).replace('T',' ') : s.checked_at
      store({id:`sticker:${s.work_id}`,key:String(s.id),title:s.title,platform:'stickers',category:'微信表情',at,summary,pending,
        action:'查看作品',target:{kind:'work',workId:s.work_id},preference:pending?'attention':'published'},s.unread,s.id,`${status[s.from_status] || s.from_status} → ${summary}`)
    }
    syncRead.run()
    for (const id of current.keys()) if (!id.startsWith('sticker:')) release.run(id)
    if (first) db.exec('UPDATE message_settings SET initialized=1')
    expire(p.retentionDays,now)
  }
  function snapshot() {
    const byId=new Map(allGroups.all().map(row=>{
      const item=JSON.parse(row.payload)
      if (!row.active) { item.pending=false; item.summary=`此前 · ${item.summary}` }
      return [row.id,{...item,events:[],unread:false,active:!!row.active}]
    }))
    const now=Date.now()
    for (const e of allEvents.all()) {
      const g=byId.get(e.group_id)
      if (!g.events.length && g.active && e.unread && e.desktop_until>now) g.alertId=e.id
      g.events.push({id:e.id,at:e.at,text:e.text,unread:!!e.unread})
      g.unread ||= !!e.unread
    }
    const groups=aggregate([...byId.values()].sort((a,b)=>b.at.localeCompare(a.at)))
    return {groups,unreadCount:groups.filter(g=>g.unread).length,pendingCount:groups.filter(g=>g.pending).length,preferences:prefs()}
  }
  function change({action,ids,preferences:p,confirmed},now) {
    if (action==='clearRead') {
      if (confirmed !== true) return {error:'请确认清空已读消息。'}
      removeRead.run(null,null,null)
      return {}
    }
    if (action==='preferences') {
      if (!p || typeof p !== 'object' || Array.isArray(p)) return {error:'通知设置无效。'}
      p={retentionDays:prefs().retentionDays,...p}
      if (!retentionOptions.includes(p.retentionDays) || Object.keys(p).length!==Object.keys(defaults).length || Object.entries(defaults).some(([k,v])=>typeof p[k]!==typeof v)) return {error:'通知设置无效。'}
      if ((p.quietStart || p.quietEnd) && (!time.test(p.quietStart)||!time.test(p.quietEnd)||p.quietStart===p.quietEnd)) return {error:'请检查免打扰起止时间。'}
      const {retentionDays,...notifications}=p
      const previous=prefs()
      db.prepare('UPDATE message_settings SET preferences=?').run(JSON.stringify(p))
      if (Object.keys(notifications).some(key=>previous[key]!==p[key])) db.exec('UPDATE message_events SET desktop_until=0 WHERE desktop_until>0')
      expire(retentionDays,now)
      return {}
    }
    if (!['read','claim'].includes(action) || !Array.isArray(ids) || !ids.length || !ids.every(id=>Number.isSafeInteger(id)&&id>0)) return {error:'请选择有效的消息。'}
    const json=JSON.stringify(ids)
    if (action==='claim') {
      const settings=prefs()
      if (!settings.desktop || quiet(settings,now.slice(11,16))) return {claimed:[]}
      const claimed=db.prepare(`UPDATE message_events SET desktop_until=0 WHERE id IN (SELECT value FROM json_each(?)) AND unread=1 AND desktop_until>?
        AND id IN (SELECT max(e.id) FROM message_events e JOIN message_groups g ON g.id=e.group_id WHERE g.active=1 GROUP BY e.group_id) RETURNING id`).all(json,Date.now())
      return {claimed:claimed.map(e=>e.id)}
    }
    db.prepare(`UPDATE sticker_reminders SET unread=0 WHERE unread=1 AND id IN (SELECT sticker_id FROM message_events WHERE id IN (SELECT value FROM json_each(?)))`).run(json)
    db.prepare('UPDATE message_events SET unread=0,desktop_until=0 WHERE unread=1 AND id IN (SELECT value FROM json_each(?))').run(json)
    expire(prefs().retentionDays,now)
    return {}
  }
  return {sync,snapshot,change}
}
