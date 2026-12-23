export async function storageRoute(service,req,res,path,query,input,response) {
  const send = (status,body) => response(res,status,body)
  const missing = () => send(404,{error:'存储任务或清理记录不存在。'})
  if (req.headers['x-desk-run'] != null || (req.headers['sec-fetch-site'] && !['same-origin','none'].includes(req.headers['sec-fetch-site']))) return send(403,{error:'请从本地工作台操作存储管理。'})
  try {
    if (req.method==='GET') {
      if (path==='projects') return send(200,await service.projects())
      if (path==='history') return send(200,{jobs:service.history(query.get('projectId'))})
      const found=/^jobs\/([\da-f-]+)(?:\/files)?$/.exec(path)
      if (!found) return missing()
      if (path.endsWith('/files')) {
        const files=service.manifest(found[1],query.get('projectId'))
        return files?send(200,{files}):missing()
      }
      const job=service.job(found[1])
      return job?send(200,job):missing()
    }
    if (req.method!=='POST') return send(405,{error:'存储操作请求方式无效。'})
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json') return send(415,{error:'请提交 JSON 表单。'})
    const body=await input(req,65536)
    if (!body || Array.isArray(body) || typeof body!=='object' || [...query].length) return send(400,{error:'存储请求无效。'})
    const fields=Object.keys(body).sort().join(',')
    if (path==='cancel-duplicate-quality' && fields==='id,key,projectId') {
      if (req.headers.origin!==`http://${req.headers.host}` || req.headers['sec-fetch-site']!=='same-origin') return send(403,{error:'请从本地工作台处理重复质检。'})
      return send(202,service.cancelDuplicate(body.projectId,body.id,body.key))
    }
    if (path==='scan' && !Object.keys(body).length) return send(202,service.scan())
    if (path==='preview' && fields==='category,projectIds') return send(202,service.preview(body.projectIds,body.category))
    if (path==='preview' && fields==='projectIds') return send(202,service.preview(body.projectIds))
    if (path==='cleanup' && fields==='confirm,deleteWork,planId,title' && body.deleteWork===true && typeof body.title==='string') return send(202,service.cleanup(body.planId,body.confirm,false,body.title))
    if (path==='cleanup' && fields==='confirm,deleteProject,planId' && body.deleteProject===true) return send(202,service.cleanup(body.planId,body.confirm,true))
    if (path==='cleanup' && fields==='confirm,planId') return send(202,service.cleanup(body.planId,body.confirm))
    if (path==='cancel' && fields==='id') return send(200,service.cancel(body.id))
    return send(400,{error:'只能提交存储操作所需的编号和确认值。'})
  } catch(e) {
    if (e.httpStatus) return send(e.httpStatus,{error:e.message})
    throw e
  }
}
