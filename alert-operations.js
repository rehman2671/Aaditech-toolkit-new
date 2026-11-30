// Tenant-scoped alert operations. Acknowledgement and operator closure are not
// proof that an endpoint was repaired. Never change notification delivery state.
const fail=code=>{throw Error(code)};
const states=['open','acknowledged','resolved'];
const severities=['info','warning','critical'];
const roles=['SUPER_ADMIN','OPERATOR','MONITORING'];
const plain=x=>x!==null&&typeof x==='object'&&Object.getPrototypeOf(x)===Object.prototype;
const tenant=x=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const text=(x,n)=>typeof x==='string'&&x.length<=n&&!/[\x00-\x1f\x7f]/.test(x);
const int=(x,max)=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=1&&x<=max;
const decimal=(x,max)=>typeof x==='string'&&/^[1-9]\d{0,9}$/.test(x)&&int(Number(x),max)?Number(x):null;
const idOf=x=>typeof x==='number'&&int(x,2147483647)?x:decimal(x,2147483647);
export function alertScope(p,write=false){if(!tenant(p?.tenant_id)||!roles.includes(p.role)||write&&p.role==='MONITORING')fail('ALERT_SCOPE_DENIED');return p.tenant_id}
export function alertQuery(q){
 if(!plain(q)||Object.keys(q).some(k=>!['status','severity','q','device_id','before','limit'].includes(k)))fail('ALERT_QUERY_INVALID');
 const {status='',severity='',q:search='',device_id='',before,limit='50'}=q;
 if(status!==''&&!states.includes(status)||severity!==''&&!severities.includes(severity)||!text(search,128)||typeof device_id!=='string'||device_id!==''&&!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(device_id)||!decimal(limit,100)||before!==undefined&&!decimal(before,2147483647))fail('ALERT_QUERY_INVALID');
 return {status,severity,search:search.trim(),device_id,before:before===undefined?null:decimal(before,2147483647),limit:decimal(limit,100)};
}
const fields='id,tenant_id,device_id,hostname,rule_name,severity,message,status,created_at,resolved_at';
export function alertListQuery(t,q){const p=[t],c=['tenant_id=?'];if(q.status){c.push('status=?');p.push(q.status)}if(q.severity){c.push('severity=?');p.push(q.severity)}if(q.device_id){c.push('device_id=?');p.push(q.device_id)}if(q.search){c.push('(INSTR(LOWER(hostname),LOWER(?))>0 OR INSTR(LOWER(rule_name),LOWER(?))>0 OR INSTR(LOWER(message),LOWER(?))>0)');p.push(q.search,q.search,q.search)}if(q.before!==null){c.push('id<?');p.push(q.before)}p.push(q.limit+1);return {sql:`SELECT ${fields} FROM alerts WHERE ${c.join(' AND ')} ORDER BY id DESC LIMIT ?`,params:p}}
export const ALERT_SQL=Object.freeze({detail:`SELECT ${fields} FROM alerts WHERE tenant_id=? AND id=? LIMIT 2`,summary:'SELECT status,severity,COUNT(*) AS total FROM alerts WHERE tenant_id=? GROUP BY status,severity',ack:"UPDATE alerts SET status='acknowledged' WHERE tenant_id=? AND id=? AND status='open'",resolve:"UPDATE alerts SET status='resolved',resolved_at=NOW(3) WHERE tenant_id=? AND id=? AND status IN ('open','acknowledged')"});
function date(v){if(v===null||v===undefined)return null;const n=v instanceof Date?v.getTime():typeof v==='string'&&v.length<=64?Date.parse(v):NaN;return Number.isFinite(n)?new Date(n).toISOString():null}
export function publicAlert(r,t){const id=idOf(r?.id);if(!id||r.tenant_id!==t||typeof r.device_id!=='string'||typeof r.hostname!=='string'||typeof r.rule_name!=='string'||typeof r.message!=='string')fail('ALERT_DATABASE_UNCONFIRMED');return {id,tenant_id:t,device_id:r.device_id,agent_id:r.device_id,hostname:r.hostname,rule_name:r.rule_name,rule:r.rule_name,severity:severities.includes(r.severity)?r.severity:'unknown',message:r.message,status:states.includes(r.status)?r.status:'unknown',created_at:date(r.created_at),resolved_at:date(r.resolved_at),technical_resolution_verified:false}}
export function summarizeAlerts(rows){if(!Array.isArray(rows))fail('ALERT_DATABASE_UNCONFIRMED');const result={total:0,open:0,acknowledged:0,resolved:0,unknown:0,critical_active:0};for(const r of rows){const n=typeof r.total==='string'&&/^\d{1,15}$/.test(r.total)?Number(r.total):r.total;if(!Number.isSafeInteger(n)||n<0||!Number.isSafeInteger(result.total+n))fail('ALERT_DATABASE_UNCONFIRMED');result.total+=n;result[states.includes(r.status)?r.status:'unknown']+=n;if(r.severity==='critical'&&['open','acknowledged'].includes(r.status))result.critical_active+=n}return result}
export function createAlertOperations(db){
 const session=()=>{const pool=db.getPool();const valid=()=>db.isMysqlConnected()&&db.getPool()===pool&&typeof pool?.query==='function';if(!valid())fail('ALERT_DATABASE_UNCONFIRMED');return async(sql,args)=>{if(!valid())fail('ALERT_DATABASE_UNCONFIRMED');const r=await pool.query(sql,args);if(!valid()||!Array.isArray(r)||!r.length)fail('ALERT_DATABASE_UNCONFIRMED');return r[0]}};
 async function detail(q,t,id){const rows=await q(ALERT_SQL.detail,[t,id]);if(!Array.isArray(rows)||rows.length>1)fail('ALERT_DATABASE_UNCONFIRMED');if(!rows.length)fail('ALERT_NOT_FOUND');const a=publicAlert(rows[0],t);if(a.id!==id)fail('ALERT_DATABASE_UNCONFIRMED');return a}
 return {
  async list(p,query){const t=alertScope(p),f=alertQuery(query),q=session(),{sql,params}=alertListQuery(t,f),rows=await q(sql,params);if(!Array.isArray(rows)||rows.length>f.limit+1)fail('ALERT_DATABASE_UNCONFIRMED');const data=rows.map(r=>publicAlert(r,t));for(let i=0;i<data.length;i++){const a=data[i];if((i&&data[i-1].id<=a.id)||(f.before!==null&&a.id>=f.before)||(f.status&&a.status!==f.status)||(f.severity&&a.severity!==f.severity)||(f.device_id&&a.device_id!==f.device_id))fail('ALERT_DATABASE_UNCONFIRMED')}const items=data.slice(0,f.limit);return {items,next_before:data.length>f.limit?String(items.at(-1).id):null,limit:f.limit,scope:'CURRENT_WORKSPACE'}},
  async summary(p){const t=alertScope(p);return summarizeAlerts(await session()(ALERT_SQL.summary,[t]))},
  async detail(p,raw){const t=alertScope(p),id=decimal(raw,2147483647);if(!id)fail('ALERT_QUERY_INVALID');return detail(session(),t,id)},
  async transition(p,raw,target){const t=alertScope(p,true),id=decimal(raw,2147483647);if(!id||!['acknowledged','resolved'].includes(target))fail('ALERT_QUERY_INVALID');const q=session(),prior=await detail(q,t,id);if(prior.status===target)return {ok:true,alert:prior,changed:false};if(!['open','acknowledged'].includes(prior.status)||target==='acknowledged'&&prior.status!=='open')fail('ALERT_STATE_CONFLICT');const result=await q(target==='acknowledged'?ALERT_SQL.ack:ALERT_SQL.resolve,[t,id]);if(![0,1].includes(result?.affectedRows))fail('ALERT_DATABASE_UNCONFIRMED');const after=await detail(q,t,id);if(after.status!==target){if(result.affectedRows===1&&target==='acknowledged'&&after.status==='resolved')return {ok:true,alert:after,changed:true};fail('ALERT_STATE_CONFLICT')}return {ok:true,alert:after,changed:result.affectedRows===1};}
 };
}
// Existing acknowledgement/resolve endpoints keep their JSON contract. Only
// explicit offline test mode may use the repository's existing fixture store.
export function registerAlertOperationsRoutes(app,db,csvRow,logAudit,env=process.env){
 const store=createAlertOperations(db);
 const wrap=fn=>async(req,res)=>{res.set('Cache-Control','no-store');try{return await fn(req,res)}catch(e){const code=e?.message,status=code==='ALERT_SCOPE_DENIED'?403:code==='ALERT_QUERY_INVALID'?400:code==='ALERT_NOT_FOUND'?404:code==='ALERT_STATE_CONFLICT'?409:503;return res.status(status).json({error:status===503?'ALERT_DATABASE_UNCONFIRMED':code})}};
 const empty=req=>{if(Object.keys(req.query||{}).length)fail('ALERT_QUERY_INVALID')};
 app.get('/api/v1/alert-operations',wrap(async(req,res)=>res.json(await store.list(req.user,req.query))));
 app.get('/api/v1/alert-operations/summary',wrap(async(req,res)=>{empty(req);return res.json(await store.summary(req.user))}));
 app.get('/api/v1/alert-operations/export',wrap(async(req,res)=>{const page=await store.list(req.user,req.query);const csv='AlertId,DeviceId,Hostname,Rule,Severity,Message,Status,CreatedAt,ResolvedAt\n'+page.items.map(a=>csvRow([a.id,a.device_id,a.hostname,a.rule,a.severity,a.message,a.status,a.created_at,a.resolved_at])).join('');res.set('Content-Type','text/csv; charset=utf-8');res.set('Content-Disposition','attachment; filename="alert_operations_page.csv"');if(page.next_before)res.set('X-Next-Before',page.next_before);return res.send(csv)}));
 app.get('/api/v1/alert-operations/:id',wrap(async(req,res)=>{empty(req);return res.json(await store.detail(req.user,req.params.id))}));
 const transition=target=>wrap(async(req,res)=>{empty(req);const t=alertScope(req.user,true),id=decimal(req.params.id,2147483647);if(!id)fail('ALERT_QUERY_INVALID');let result;
 if(env.NODE_ENV==='test'&&!db.isMysqlConnected()){const prior=await db.getAlertById(id);if(!prior||prior.tenant_id!==t)fail('ALERT_NOT_FOUND');if(prior.status===target)result={ok:true,alert:prior,changed:false};else{if(!['open','acknowledged'].includes(prior.status)||target==='acknowledged'&&prior.status!=='open')fail('ALERT_STATE_CONFLICT');if(target==='acknowledged')await db.updateAlert(id,{status:target});else await db.resolveAlert(id);result={ok:true,alert:{...prior,status:target,...(target==='resolved'?{resolved_at:new Date().toISOString()}:{})},changed:true}}}
 else result=await store.transition(req.user,req.params.id,target);
 if(result.changed)logAudit(req.user,target==='acknowledged'?'ALERT_ACKNOWLEDGED':'ALERT_RESOLVED',`Alert:${id}`,{status:target,technical_resolution_verified:false},req);
 return res.json({...result,technical_resolution_verified:false});});
 app.post(['/api/v1/alerts/:id/acknowledge','/api/alerts/:id/ack','/api/alerts/:id/acknowledge'],transition('acknowledged'));
 app.post(['/api/v1/alerts/:id/resolve','/api/alerts/:id/resolve'],transition('resolved'));
}
