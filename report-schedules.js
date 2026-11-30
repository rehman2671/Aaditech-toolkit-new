// Recurring in-workspace report materialization. No external delivery, no
// unattended privilege grant. One schedule per report kind per workspace.
import {randomUUID} from 'node:crypto';
import {createReportStore,reportQuery,REPORT_KINDS,reportCSV,reportXLSX,reportPDF} from './report-center.js';
import {assetQuery} from './asset-registry.js';
import {alertQuery} from './alert-operations.js';
const DAY=86400000,LEASE=300000,RETRY=900000,MAX_BYTES=512*1024;
const fail=code=>{throw Error(code)};
const plain=v=>v!==null&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype;
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const actor=v=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0&&v<=2147483647?v:typeof v==='string'&&/^[1-9][0-9]{0,9}$/.test(v)&&+v<=2147483647?+v:null;
const time=v=>Number.isSafeInteger(v)&&v>=0&&v<=8640000000000000;
const same=(a,b)=>Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>a[k]===b[k]);
const exact=(v,keys)=>plain(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const prefix=t=>'tenant:'+t+':report-schedule:v1:';
const key=(t,k)=>prefix(t)+k;
const globalPattern='tenant:%:report-schedule:v1:%';
const clock='FLOOR(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))*1000)';
export const SCHEDULE_SQL=Object.freeze({
 clock:'SELECT '+clock+' AS now_ms',
 owner:"SELECT u.id, CASE WHEN u.tenant_id=t.id THEN u.role ELSE m.role END AS role FROM users u INNER JOIN tenants t ON t.id=? LEFT JOIN user_workspace_memberships m ON m.user_id=u.id AND m.tenant_id=t.id AND UPPER(m.status)='ACTIVE' WHERE u.id=? AND u.active=1 AND UPPER(u.status)='ACTIVE' AND UPPER(t.status)='ACTIVE' AND (u.tenant_id=t.id OR m.user_id IS NOT NULL) LIMIT 2",
 get:'SELECT setting_key,setting_value FROM system_settings WHERE setting_key=? LIMIT 2',
 list:'SELECT setting_key FROM system_settings WHERE setting_key LIKE ? AND setting_key>? ORDER BY setting_key LIMIT ?',
 insert:'INSERT INTO system_settings(setting_key,setting_value,updated_at) VALUES(?,?,CURRENT_TIMESTAMP(3))',
 change:"UPDATE system_settings SET setting_value=?,updated_at=CURRENT_TIMESTAMP(3) WHERE setting_key=? AND JSON_TYPE(JSON_EXTRACT(setting_value,'$.revision'))='INTEGER' AND JSON_EXTRACT(setting_value,'$.revision')=? AND JSON_UNQUOTE(JSON_EXTRACT(setting_value,'$.generation'))=?",
 finish:"UPDATE system_settings SET setting_value=?,updated_at=CURRENT_TIMESTAMP(3) WHERE setting_key=? AND JSON_TYPE(JSON_EXTRACT(setting_value,'$.revision'))='INTEGER' AND JSON_EXTRACT(setting_value,'$.revision')=? AND JSON_UNQUOTE(JSON_EXTRACT(setting_value,'$.generation'))=? AND JSON_UNQUOTE(JSON_EXTRACT(setting_value,'$.lease_id'))=? AND JSON_EXTRACT(setting_value,'$.lease_until')>"+clock
});
function principal(p){const id=actor(p?.id);if(!uuid(p?.tenant_id)||p.role!=='SUPER_ADMIN'||!id)fail('SCHEDULE_SCOPE_DENIED');return {tenant:p.tenant_id,id};}
export function scheduleDefinition(b){
 if(!exact(b,['request_id','cadence','query'])||!uuid(b.request_id)||!['daily','weekly'].includes(b.cadence)||!plain(b.query)||Object.hasOwn(b.query,'format')||['after','before','offset'].some(k=>Object.hasOwn(b.query,k)))fail('SCHEDULE_INVALID');
 let q;try{q=reportQuery(b.query)}catch{fail('SCHEDULE_INVALID')}
 if(q.filters.limit&&+q.filters.limit>10)fail('SCHEDULE_INVALID');
 try{if(q.kind==='assets')assetQuery(q.filters);if(q.kind==='alerts')alertQuery(q.filters)}catch{fail('SCHEDULE_INVALID')}
 // Only first page or specified historical range. No saved cursor.
 delete q.filters.offset;
 return {request_id:b.request_id,cadence:b.cadence,query:{kind:q.kind,...q.filters}};
}
export function nextDue(due,cadence,now){const step=cadence==='daily'?DAY:7*DAY;return due+(Math.floor(Math.max(0,now-due)/step)+1)*step;}
function parseKey(k){if(typeof k!=='string')return null;const m=/^tenant:([a-f0-9-]{36}):report-schedule:v1:([a-z_]+)$/.exec(k);return m&&uuid(m[1])&&REPORT_KINDS.includes(m[2])?{tenant:m[1],kind:m[2]}:null;}
function checkSnapshot(s,r){
 if(!exact(s,['generated_ms','expires_ms','report'])||!time(s.generated_ms)||s.expires_ms!==s.generated_ms+7*DAY||!plain(s.report))fail('SCHEDULE_STORAGE_INVALID');const x=s.report;
 if(!exact(x,['kind','title','generated_at','scope','coverage','filters','next_cursor','columns','rows','compliance_verified','scheduled_delivery'])||typeof x.title!=='string'||x.title.length>128||!plain(x.filters)||!same(x.filters,reportQuery(r.query).filters)||!(x.next_cursor===null||plain(x.next_cursor)&&Object.keys(x.next_cursor).length===1&&Object.keys(x.next_cursor).every(k=>['after','before','offset'].includes(k))&&Object.values(x.next_cursor).every(v=>typeof v==='string'||Number.isSafeInteger(v)))||x.kind!==r.query.kind||x.scope!=='CURRENT_WORKSPACE'||x.coverage!=='REQUESTED_PAGE_NOT_FLEET_ATTESTATION'||x.compliance_verified!==false||x.scheduled_delivery!==false||x.generated_at!==new Date(s.generated_ms).toISOString()||!Array.isArray(x.columns)||x.columns.length<1||x.columns.length>16||x.columns.some(c=>typeof c!=='string'||c.length>128)||!Array.isArray(x.rows)||x.rows.length>1600||x.rows.some(row=>!Array.isArray(row)||row.length!==x.columns.length||row.some(v=>v!==null&&!(typeof v==='number'&&Number.isFinite(v))&&!(typeof v==='string'&&v.length<=8192)))||Buffer.byteLength(JSON.stringify(x))>MAX_BYTES)fail('SCHEDULE_STORAGE_INVALID');return s;
}
export function validateSchedule(r,t,k){
 const fields=['tenant_id','owner_id','generation','request_id','cadence','query','revision','state','next_due','retry_at','lease_id','lease_until','last_outcome','snapshot'];
 if(!exact(r,fields)||r.tenant_id!==t||!uuid(r.generation)||!actor(r.owner_id)||typeof r.owner_id!=='number'||r.query?.kind!==k||!Number.isSafeInteger(r.revision)||r.revision<1||!['ACTIVE','PAUSED','SUSPENDED'].includes(r.state)||!time(r.next_due)||!time(r.retry_at)||!['NOT_RUN','READY','FAILED','OWNER_DENIED','PAUSED'].includes(r.last_outcome)||!(r.lease_id===null&&r.lease_until===0||uuid(r.lease_id)&&time(r.lease_until)&&r.lease_until>0&&r.state==='ACTIVE'))fail('SCHEDULE_STORAGE_INVALID');
 const d=scheduleDefinition({request_id:r.request_id,cadence:r.cadence,query:r.query});if(!same(d.query,r.query))fail('SCHEDULE_STORAGE_INVALID');if(r.snapshot!==null)checkSnapshot(r.snapshot,r);return r;
}
function project(r,now,viewer){return {kind:r.query.kind,cadence:r.cadence,query:r.owner_id===viewer?r.query:null,revision:r.revision,generation:r.generation,state:r.state,next_due:new Date(r.next_due).toISOString(),last_outcome:r.last_outcome,owner_id:r.owner_id,owned:r.owner_id===viewer,report_available:r.owner_id===viewer&&r.snapshot!==null&&r.snapshot.expires_ms>now,generated_at:r.owner_id===viewer&&r.snapshot?.expires_ms>now?r.snapshot.report.generated_at:null,external_delivery:false,coverage:'REQUESTED_PAGE_NOT_FLEET_ATTESTATION'};}
export function createScheduleStore(db,generate=(p,q,now)=>createReportStore(db).generate(p,q,now)){
 function session(){const pool=db.getPool();if(!db.isMysqlConnected()||!pool?.query)fail('SCHEDULE_UNAVAILABLE');return async(sql,args=[])=>{if(!db.isMysqlConnected()||db.getPool()!==pool)fail('SCHEDULE_UNAVAILABLE');const [rows]=await pool.query(sql,args);if(!db.isMysqlConnected()||db.getPool()!==pool)fail('SCHEDULE_UNAVAILABLE');return rows;};}
 async function now(q){const rows=await q(SCHEDULE_SQL.clock);const n=Number(rows?.[0]?.now_ms);if(!Array.isArray(rows)||rows.length!==1||rows[0].now_ms==null||!time(n))fail('SCHEDULE_UNAVAILABLE');return n;}
 async function owner(q,t,id){const rows=await q(SCHEDULE_SQL.owner,[t,id]);if(!Array.isArray(rows)||rows.length>1)fail('SCHEDULE_UNAVAILABLE');return rows.length===1&&actor(rows[0].id)===id&&['SUPER_ADMIN','ADMIN'].includes(String(rows[0].role).toUpperCase());}
 async function authorized(q,p){const a=principal(p);if(!await owner(q,a.tenant,a.id))fail('SCHEDULE_SCOPE_DENIED');return a;}
 async function get(q,t,k){if(!REPORT_KINDS.includes(k))fail('SCHEDULE_INVALID');const rows=await q(SCHEDULE_SQL.get,[key(t,k)]);if(!Array.isArray(rows)||rows.length>1)fail('SCHEDULE_UNAVAILABLE');if(!rows.length)return null;if(rows[0].setting_key!==key(t,k))fail('SCHEDULE_STORAGE_INVALID');let r=rows[0].setting_value;if(typeof r==='string'){if(Buffer.byteLength(r)>MAX_BYTES+16384)fail('SCHEDULE_STORAGE_INVALID');r=JSON.parse(r);}return validateSchedule(r,t,k);}
 async function cas(q,r,next,finishing=false){validateSchedule(next,r.tenant_id,r.query.kind);const a=[JSON.stringify(next),key(r.tenant_id,r.query.kind),r.revision,r.generation,...(finishing?[r.lease_id]:[])];const result=await q(finishing?SCHEDULE_SQL.finish:SCHEDULE_SQL.change,a);if(![0,1].includes(result?.affectedRows))fail('SCHEDULE_UNAVAILABLE');return result.affectedRows===1;}
 async function list(p){const q=session(),a=await authorized(q,p),n=await now(q),out=[];for(const k of REPORT_KINDS){const r=await get(q,a.tenant,k);if(r)out.push(project(r,n,a.id));}if(!await owner(q,a.tenant,a.id))fail('SCHEDULE_SCOPE_DENIED');return out;}
 async function create(p,b){const d=scheduleDefinition(b),q=session(),a=await authorized(q,p),n=await now(q),k=d.query.kind;
  const r={tenant_id:a.tenant,owner_id:a.id,generation:randomUUID(),...d,revision:1,state:'ACTIVE',next_due:n,retry_at:0,lease_id:null,lease_until:0,last_outcome:'NOT_RUN',snapshot:null};
  const old=await get(q,a.tenant,k);if(old){if(old.owner_id===a.id&&old.request_id===d.request_id&&same(old.query,d.query)&&old.cadence===d.cadence)return project(old,n,a.id);fail('SCHEDULE_CONFLICT');}
  try{const result=await q(SCHEDULE_SQL.insert,[key(a.tenant,k),JSON.stringify(r)]);if(result?.affectedRows!==1)fail('SCHEDULE_UNAVAILABLE');}catch(e){const stored=await get(q,a.tenant,k);if(stored?.owner_id===a.id&&stored.request_id===d.request_id&&stored.cadence===d.cadence&&same(stored.query,d.query))return project(stored,n,a.id);if(e?.code!=='ER_DUP_ENTRY')throw e;fail('SCHEDULE_CONFLICT');}return project(r,n,a.id);
 }
 async function change(p,k,b){if(!exact(b,['revision','generation','action'])||!uuid(b.generation)||!Number.isSafeInteger(b.revision)||b.revision<1||!['pause','resume','remove'].includes(b.action))fail('SCHEDULE_INVALID');const q=session(),a=await authorized(q,p),r=await get(q,a.tenant,k);if(!r)fail('SCHEDULE_NOT_FOUND');if(r.revision!==b.revision||r.generation!==b.generation)fail('SCHEDULE_CONFLICT');const n=await now(q);
  // Tenant admins can stop/remove orphan schedules, never download another owner's data or resume another owner's job.
  if(b.action==='resume'&&(r.owner_id!==a.id||r.state==='ACTIVE'))fail('SCHEDULE_CONFLICT');
  if(b.action==='remove'){if(r.state==='ACTIVE')fail('SCHEDULE_CONFLICT');const result=await q("DELETE FROM system_settings WHERE setting_key=? AND JSON_EXTRACT(setting_value,'$.revision')=? AND JSON_UNQUOTE(JSON_EXTRACT(setting_value,'$.generation'))=?",[key(a.tenant,k),r.revision,r.generation]);if(result?.affectedRows!==1)fail('SCHEDULE_CONFLICT');return {removed:true};}
  const resume=b.action==='resume',next={...r,revision:r.revision+1,state:resume?'ACTIVE':'PAUSED',next_due:resume?n:r.next_due,retry_at:0,lease_id:null,lease_until:0,last_outcome:resume?'NOT_RUN':'PAUSED',snapshot:!resume?null:r.snapshot};if(!await cas(q,r,next))fail('SCHEDULE_CONFLICT');return project(next,n,a.id);
 }
 async function download(p,k){const q=session(),a=await authorized(q,p),r=await get(q,a.tenant,k),n=await now(q);if(!r||r.owner_id!==a.id||!r.snapshot||r.snapshot.expires_ms<=n)fail('SCHEDULE_NOT_FOUND');if(!await owner(q,a.tenant,a.id))fail('SCHEDULE_SCOPE_DENIED');return r.snapshot.report;}
 async function tick(k){const scope=parseKey(k);if(!scope)return 'INVALID_KEY';const q=session(),r=await get(q,scope.tenant,scope.kind);if(!r)return 'MISSING';const n=await now(q);let cur=r;
  if(r.snapshot&&r.snapshot.expires_ms<=n){const next={...r,revision:r.revision+1,snapshot:null};if(!await cas(q,r,next))return 'RACE';cur=next;}
  if(cur.state!=='ACTIVE'||cur.next_due>n||cur.retry_at>n||cur.lease_until>n)return 'NOT_DUE';
  if(!await owner(q,scope.tenant,cur.owner_id)){const next={...cur,revision:cur.revision+1,state:'SUSPENDED',lease_id:null,lease_until:0,last_outcome:'OWNER_DENIED',snapshot:null};return await cas(q,cur,next)?'SUSPENDED':'RACE';}
  const claim={...cur,revision:cur.revision+1,lease_id:randomUUID(),lease_until:n+LEASE};if(!await cas(q,cur,claim))return 'RACE';let report=null,outcome='FAILED';
  try{report=await generate({id:claim.owner_id,tenant_id:scope.tenant,role:'SUPER_ADMIN'},claim.query,n);checkSnapshot({generated_ms:n,expires_ms:n+7*DAY,report},claim);outcome='READY';}catch{report=null;}
  const end=await now(q),allowed=await owner(q,scope.tenant,claim.owner_id);if(!allowed){report=null;outcome='OWNER_DENIED';}
  const next={...claim,revision:claim.revision+1,state:allowed?'ACTIVE':'SUSPENDED',lease_id:null,lease_until:0,last_outcome:outcome,next_due:outcome==='READY'?nextDue(claim.next_due,claim.cadence,end):claim.next_due,retry_at:outcome==='FAILED'?end+RETRY:0,snapshot:!allowed?null:report?{generated_ms:n,expires_ms:n+7*DAY,report}:claim.snapshot?.expires_ms>end?claim.snapshot:null};
  return await cas(q,claim,next,true)?outcome:'LEASE_LOST';
 }
 async function scan(after=''){const q=session(),rows=await q(SCHEDULE_SQL.list,[globalPattern,after,10]);if(!Array.isArray(rows)||rows.length>10||rows.some(r=>typeof r.setting_key!=='string'||r.setting_key<=after))fail('SCHEDULE_UNAVAILABLE');return rows.map(r=>r.setting_key);}
 return {list,create,change,download,tick,scan};
}
export function startReportScheduleWorker(store,{interval=60000,onError=()=>{}}={}){let stopped=false,running=null,cursor='';const run=()=>{if(stopped||running)return running;running=(async()=>{const keys=await store.scan(cursor);for(const k of keys){if(stopped)break;try{await store.tick(k)}catch{onError('SCHEDULE_TICK_FAILED')}cursor=k;}if(keys.length<10)cursor='';})().catch(()=>onError('SCHEDULE_SCAN_FAILED')).finally(()=>{running=null});return running;};const timer=setInterval(run,interval);timer.unref?.();void run();return async()=>{stopped=true;clearInterval(timer);await running;};}
export function registerReportScheduleRoutes(app,db,csvRow,logAudit){const store=createScheduleStore(db);const wrap=fn=>async(req,res)=>{res.set('Cache-Control','no-store');try{await fn(req,res)}catch(e){const status=e.message==='SCHEDULE_SCOPE_DENIED'?403:e.message==='SCHEDULE_INVALID'?400:e.message==='REPORT_DATA_LIMIT'?413:e.message==='SCHEDULE_CONFLICT'?409:e.message==='SCHEDULE_NOT_FOUND'?404:503;return res.status(status).json({error:status===503?'SCHEDULE_UNAVAILABLE':e.message});}};
 const base='/api/v1/report-schedules';app.get(base,wrap(async(req,res)=>{if(Object.keys(req.query||{}).length)fail('SCHEDULE_INVALID');return res.json({items:await store.list(req.user)});}));app.post(base,wrap(async(req,res)=>{if(!req.is('application/json')||Object.keys(req.query||{}).length)fail('SCHEDULE_INVALID');const r=await store.create(req.user,req.body);logAudit(req.user,'REPORT_SCHEDULE_CREATED','Report:'+r.kind,{revision:r.revision},req);res.status(201).json(r);}));app.put(base+'/:kind',wrap(async(req,res)=>{if(!req.is('application/json')||Object.keys(req.query||{}).length)fail('SCHEDULE_INVALID');const r=await store.change(req.user,req.params.kind,req.body);logAudit(req.user,'REPORT_SCHEDULE_CHANGED','Report:'+req.params.kind,{action:req.body.action},req);res.json(r);}));app.get(base+'/:kind/download',wrap(async(req,res)=>{const format=req.query.format??'json';if(Object.keys(req.query).some(k=>k!=='format')||!['json','csv','xlsx','pdf'].includes(format))fail('SCHEDULE_INVALID');const r=await store.download(req.user,req.params.kind),output=format==='json'?JSON.stringify(r):format==='csv'?reportCSV(r,csvRow):format==='xlsx'?reportXLSX(r):reportPDF(r);logAudit(req.user,'SCHEDULED_REPORT_DOWNLOADED','Report:'+r.kind,{format},req);res.set('Content-Type',{json:'application/json',csv:'text/csv; charset=utf-8',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',pdf:'application/pdf'}[format]).set('Content-Disposition','attachment; filename="aaditech-scheduled-'+r.kind+'.'+format+'"').send(output);}));return store;
}
