import {randomUUID} from 'node:crypto';
import {operationsScope} from './operations-center.js';

const problem=(code,status=400)=>{throw Object.assign(Error(code),{httpStatus:status})};
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);

// A server-owned, exact host:port allowlist is the network authorization boundary.
// Nothing from imported observations or a model can expand this list.
export function validateMonitor(body,env=process.env){
 if(!body||Array.isArray(body)||typeof body!=='object')problem('INVALID_MONITOR');
 const name=body.name;
 if(typeof name!=='string'||!name.trim()||name.length>128||/[\x00-\x1f\x7f]/.test(name))problem('INVALID_MONITOR_NAME');
 let u;try{u=new URL(body.target_url)}catch{problem('INVALID_MONITOR_URL')}
 if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash||u.href.length>512)problem('INVALID_MONITOR_URL');
 const allowed=String(env.OPERATIONS_MONITOR_TARGETS||'127.0.0.1:3000,127.0.0.1:3443').split(',').map(v=>v.trim().toLowerCase()).filter(Boolean);
 const authority=u.hostname.toLowerCase()+':'+(u.port||(u.protocol==='https:'?'443':'80'));
 if(!allowed.includes(authority))problem('MONITOR_TARGET_NOT_AUTHORIZED',403);
 const expected=body.expected_status??200,interval=body.interval_sec??300;
 if(!Number.isInteger(expected)||expected<200||expected>599||!Number.isInteger(interval)||interval<60||interval>86400||body.enabled!==undefined&&typeof body.enabled!=='boolean')problem('INVALID_MONITOR_SETTINGS');
 return {name:name.trim(),target_url:u.href,expected_status:expected,interval_sec:interval,enabled:body.enabled??true};
}

export async function probeHttpMonitor(m,{fetcher=fetch,now=()=>performance.now()}={}){
 const start=now();
 try{
  const r=await fetcher(m.target_url,{method:'GET',redirect:'manual',signal:AbortSignal.timeout(5000),headers:{'User-Agent':'AadiTech-Availability/1.0','Accept':'*/*'}});
  // Do not retain website content, follow redirects or execute JavaScript.
  await r.body?.cancel();
  return {status:r.status===m.expected_status?'UP':'DOWN',http_status:r.status,latency_ms:Math.max(0,now()-start),error_code:null};
 }catch(e){return {status:'ERROR',http_status:null,latency_ms:Math.max(0,now()-start),error_code:e?.name==='TimeoutError'?'TIMEOUT':'NETWORK_OR_TLS_ERROR'}}
}

export function registerMonitorRoutes(app,store,{env=process.env,logAudit}={}){
 const query=store.query;
 const wrap=(write,fn)=>async(req,res)=>{res.setHeader('Cache-Control','no-store');try{return await fn(req,res,operationsScope(req.user,write))}catch(e){res.status(e.httpStatus||503).json({error:e.httpStatus?e.message:'MONITOR_UNAVAILABLE'})}};
 const list=t=>query(`SELECT m.*,(SELECT COUNT(*) FROM operations_http_checks c WHERE c.tenant_id=m.tenant_id AND c.monitor_id=m.id AND c.checked_at>=DATE_SUB(NOW(3),INTERVAL 24 HOUR)) AS observed_checks_24h,(SELECT SUM(c.status='UP') FROM operations_http_checks c WHERE c.tenant_id=m.tenant_id AND c.monitor_id=m.id AND c.checked_at>=DATE_SUB(NOW(3),INTERVAL 24 HOUR)) AS successful_checks_24h FROM operations_http_monitors m WHERE m.tenant_id=? ORDER BY m.created_at DESC LIMIT 100`,[t]);
 async function run(t,id,{due=false}={}){
  if(!uuid(id))problem('INVALID_MONITOR_ID');
  const rows=await query('SELECT * FROM operations_http_monitors WHERE tenant_id=? AND id=?',[t,id]);const m=rows[0];
  if(!m)problem('MONITOR_NOT_FOUND',404);if(!m.enabled)problem('MONITOR_DISABLED',409);
  // Revalidate against current server policy, including checks queued before a policy change.
  validateMonitor({...m,enabled:Boolean(m.enabled)},env);
  const claimed=await query('UPDATE operations_http_monitors SET lease_until=DATE_ADD(NOW(3),INTERVAL 15 SECOND) WHERE tenant_id=? AND id=? AND revision=? AND enabled=1 AND (lease_until IS NULL OR lease_until<NOW(3))'+(due?' AND next_run_at<=NOW(3)':''),[t,id,m.revision]);
  if(claimed.affectedRows!==1)problem('MONITOR_BUSY_OR_CHANGED',409);
  const result=await probeHttpMonitor(m);
  // Revision-checked commit: a disable/reconfigure cannot publish an old result.
  await store.monitorResult(t,m,result);
  return result;
 }
 app.get('/api/v1/operations/monitors',wrap(false,async(req,res,t)=>res.json({items:await list(t),allowed_targets:String(env.OPERATIONS_MONITOR_TARGETS||'127.0.0.1:3000,127.0.0.1:3443').split(','),measurement:'HTTP response status and response-header latency; not a browser journey or contracted SLA'})));
 app.post('/api/v1/operations/monitors',wrap(true,async(req,res,t)=>{const m=validateMonitor(req.body,env),id=randomUUID();await store.createMonitor(t,id,m);logAudit?.(req.user,'HTTP_MONITOR_CREATED',id,{target:m.target_url},req);res.status(201).json({id})}));
 app.patch('/api/v1/operations/monitors/:id',wrap(true,async(req,res,t)=>{if(!uuid(req.params.id)||!Number.isSafeInteger(req.body?.revision)||req.body.revision<1||typeof req.body.enabled!=='boolean')problem('INVALID_MONITOR_UPDATE');const r=await query('UPDATE operations_http_monitors SET enabled=?,revision=revision+1,lease_until=NULL,next_run_at=NOW(3) WHERE tenant_id=? AND id=? AND revision=?',[req.body.enabled,t,req.params.id,req.body.revision]);if(r.affectedRows!==1)problem('MONITOR_CHANGED_OR_NOT_FOUND',409);logAudit?.(req.user,'HTTP_MONITOR_ENABLED',req.params.id,{enabled:req.body.enabled},req);res.json({ok:true})}));
 app.post('/api/v1/operations/monitors/:id/run',wrap(true,async(req,res,t)=>res.json(await run(t,req.params.id))));
 app.get('/api/v1/operations/monitors/:id/checks',wrap(false,async(req,res,t)=>{if(!uuid(req.params.id))problem('INVALID_MONITOR_ID');res.json({items:await query('SELECT status,http_status,latency_ms,error_code,checked_at FROM operations_http_checks WHERE tenant_id=? AND monitor_id=? ORDER BY id DESC LIMIT 200',[t,req.params.id])})}));
 return {run};
}

// A bounded, non-overlapping worker. SQL leases coordinate multiple server workers.
export function startOperationsWorker(store,monitors,{intervalMs=30000,onError=()=>{}}={}){
 let stopped=false,pending=null;
 async function tick(){
  if(stopped||pending)return;
  pending=(async()=>{
   const tenants=await store.query("SELECT DISTINCT a.tenant_id FROM alerts a WHERE a.status IN ('open','acknowledged') AND NOT EXISTS (SELECT 1 FROM operations_incidents i WHERE i.tenant_id=a.tenant_id AND i.source_alert_id=a.id) LIMIT 25");
   for(const r of tenants){if(stopped)break;await store.syncAlerts(r.tenant_id,{id:null})}
   await store.query('DELETE FROM operations_http_checks WHERE checked_at<DATE_SUB(NOW(3),INTERVAL 90 DAY) LIMIT 1000');
   const due=await store.query('SELECT id,tenant_id FROM operations_http_monitors WHERE enabled=1 AND next_run_at<=NOW(3) AND (lease_until IS NULL OR lease_until<NOW(3)) ORDER BY next_run_at LIMIT 8');
   for(const m of due){if(stopped)break;try{await monitors.run(m.tenant_id,m.id,{due:true})}catch(e){if(e.httpStatus!==409)onError('OPERATIONS_MONITOR_CHECK_UNAVAILABLE')}}
  })().catch(()=>onError('OPERATIONS_BACKGROUND_UNAVAILABLE')).finally(()=>{pending=null});
  await pending;
 }
 const timer=setInterval(tick,intervalMs);timer.unref();void tick();
 return async()=>{stopped=true;clearInterval(timer);await pending};
}
