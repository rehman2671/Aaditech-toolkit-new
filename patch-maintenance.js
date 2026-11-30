// Durable maintenance PLANNING only. Nothing in this module admits execution.
import {normalizeUpdates} from './fleet-evidence.js';
export const MAX_PLANS_PAGE=50;
const DAY=86400000,MAX_AGE_US=DAY*1000;
const fail=(code)=>{throw Error(code)};
const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const deviceId=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(v);
const kbId=v=>typeof v==='string'&&/^KB[0-9]{4,10}$/.test(v);
const actorId=v=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0?String(v):typeof v==='string'&&/^[1-9][0-9]{0,15}$/.test(v)&&Number.isSafeInteger(Number(v))?v:null;
const iso=v=>{if(typeof v!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v))return false;const n=Date.parse(v);return Number.isFinite(n)&&new Date(n).toISOString()===v};
const reason=v=>typeof v==='string'&&v.length>=1&&v.length<=256&&v.trim()===v&&!/[\u0000-\u001f\u007f]/.test(v);
const roles=['SUPER_ADMIN','OPERATOR','MONITORING'];
const actions=['CREATE','REVIEW','CANCEL'];
const states=['DRAFT','REVIEWED','CANCELLED'];
const exact=(v,keys)=>obj(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const prefix=t=>'tenant:'+t+':patch-maintenance:v1:';
const key=(t,id)=>prefix(t)+id;
const eventId=v=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0?String(v):typeof v==='string'&&/^[1-9][0-9]{0,19}$/.test(v)&&BigInt(v)<=18446744073709551615n?v:null;
const safeInt=v=>typeof v==='number'&&Number.isSafeInteger(v)?v:typeof v==='string'&&/^(0|[1-9][0-9]{0,15})$/.test(v)&&Number.isSafeInteger(Number(v))?Number(v):null;
export const SQL=Object.freeze({
 clock:"SELECT DATE_FORMAT(UTC_TIMESTAMP(3),'%Y-%m-%dT%H:%i:%s.%fZ') AS now_utc",
 evidence:`SELECT d.id AS device_id,d.tenant_id,d.agent_token_revoked,e.id AS event_id,e.tenant_id AS event_tenant,e.device_id AS event_device,e.sanitized,e.payload,TIMESTAMPDIFF(MICROSECOND,e.captured_at,NOW(3)) AS age_us FROM devices d LEFT JOIN events e ON e.id=(SELECT x.id FROM events x WHERE x.tenant_id=d.tenant_id AND x.device_id=d.id AND x.kind='updatecompliance' ORDER BY x.captured_at DESC,x.id DESC LIMIT 1) WHERE d.tenant_id=? AND d.id=? LIMIT 2`,
 get:'SELECT setting_key,setting_value FROM system_settings WHERE setting_key=? LIMIT 2',
 list:'SELECT setting_key,setting_value FROM system_settings WHERE setting_key LIKE ? AND setting_key > ? ORDER BY setting_key LIMIT ?',
 insert:"INSERT INTO system_settings (setting_key,setting_value,updated_at) SELECT ?,?,UTC_TIMESTAMP(3) WHERE UTC_TIMESTAMP(3)<STR_TO_DATE(?, '%Y-%m-%dT%H:%i:%s.%fZ')",
 change:"UPDATE system_settings SET setting_value=?,updated_at=UTC_TIMESTAMP(3) WHERE setting_key=? AND JSON_TYPE(JSON_EXTRACT(setting_value,'$.revision'))='INTEGER' AND JSON_EXTRACT(setting_value,'$.revision')=? AND JSON_UNQUOTE(JSON_EXTRACT(setting_value,'$.state'))=?",
 review:"UPDATE system_settings SET setting_value=?,updated_at=UTC_TIMESTAMP(3) WHERE setting_key=? AND JSON_TYPE(JSON_EXTRACT(setting_value,'$.revision'))='INTEGER' AND JSON_EXTRACT(setting_value,'$.revision')=? AND JSON_UNQUOTE(JSON_EXTRACT(setting_value,'$.state'))=? AND UTC_TIMESTAMP(3)<STR_TO_DATE(?, '%Y-%m-%dT%H:%i:%s.%fZ')"
});
export function authorize(principal,action='READ'){
 const actor=actorId(principal?.id);
 if(!uuid(principal?.tenant_id)||!actor||!roles.includes(principal.role))fail('PLAN_SCOPE_DENIED');
 if(action==='REVIEW'&&principal.role!=='SUPER_ADMIN'||['CREATE','CANCEL'].includes(action)&&principal.role==='MONITORING')fail('PLAN_SCOPE_DENIED');
 return {tenant:principal.tenant_id,actor};
}
export function validateDraft(body){
 if(!exact(body,['request_id','device_id','kb','start_at','end_at','reason'])||!uuid(body.request_id)||!deviceId(body.device_id)||!kbId(body.kb)||!iso(body.start_at)||!iso(body.end_at)||!reason(body.reason))fail('PLAN_INVALID');
 const duration=Date.parse(body.end_at)-Date.parse(body.start_at);
 if(duration<15*60000||duration>8*3600000)fail('PLAN_INVALID_WINDOW');
 return {...body};
}
export function validateWindow(d,now){
 if(!iso(now)||Date.parse(d.start_at)<=Date.parse(now)||Date.parse(d.end_at)>Date.parse(now)+90*DAY)fail('PLAN_INVALID_WINDOW');
}
export function parsePlanPage(q={}){
 if(!obj(q)||Object.keys(q).some(k=>!['limit','after'].includes(k)))fail('PLAN_INVALID');
 const {limit='25',after=''}=q;
 if(typeof limit!=='string'||!/^(?:[1-9]|[1-4][0-9]|50)$/.test(limit)||after!==''&&!uuid(after))fail('PLAN_INVALID');
 return {limit:+limit,after};
}
// The read-only post-window observation uses the same latest owner-scoped
// event and database UTC clock in a single query. Receipt is not capture.
export const PATCH_OBSERVATION_SQL=SQL.evidence.replace('SELECT d.id AS',"SELECT DATE_FORMAT(UTC_TIMESTAMP(3),'%Y-%m-%dT%H:%i:%s.%fZ') AS now_utc,d.id AS");
export function projectPatchObservation(plan,rows){
 validateRecord(plan,plan.tenant_id,plan.id);
 const base={plan_id:plan.id,revision:plan.revision,device_id:plan.device_id,kb:plan.kb,observation:'NOT_VERIFIED',received_at:null,event_id:null,execution_authorized:false,installation_verified:false,source:'HISTORICAL_AGENT_RECEIPT_NOT_POSTCONDITION'};
 if(plan.state!=='REVIEWED')return {...base,observation:'PLAN_NOT_REVIEWED'};
 if(!Array.isArray(rows)||rows.length>1)fail('PLAN_DATABASE_UNCONFIRMED');
 if(!rows.length)return {...base,observation:'DEVICE_NOT_AVAILABLE'};
 const r=rows[0];if(r.tenant_id!==plan.tenant_id||r.device_id!==plan.device_id)fail('PLAN_DATABASE_UNCONFIRMED');
 if(![0,false,'0'].includes(r.agent_token_revoked))return {...base,observation:'DEVICE_NOT_AVAILABLE'};
 const eid=eventId(r.event_id),us=safeInt(r.age_us),now=typeof r.now_utc==='string'?r.now_utc.replace(/(\.\d{3})\d{3}Z$/,'$1Z'):null;
 if(!iso(now))fail('PLAN_DATABASE_UNCONFIRMED');
 if(now<plan.start_at)return {...base,observation:'WINDOW_NOT_STARTED'};
 if(!eid||us===null||us<0||us>MAX_AGE_US||r.event_tenant!==plan.tenant_id||r.event_device!==plan.device_id||![1,true,'1'].includes(r.sanitized))return base;
 // Conservative floor: rounding cannot move a receipt beyond its true time.
 const received=new Date(Date.parse(now)-Math.ceil(us/1000)).toISOString();
 if(received<plan.start_at||plan.history.some(h=>h.evidence_event_id===eid))return {...base,observation:'NO_NEW_WINDOW_RECEIPT'};
 let payload=r.payload;
 try{if(typeof payload==='string'){if(Buffer.byteLength(payload)>262144)return base;payload=JSON.parse(payload)}if(!obj(payload)||Object.hasOwn(payload,'error')||Object.hasOwn(payload,'text'))return base;const p=normalizeUpdates(payload);const installed=p.installed_kbs?.includes(plan.kb)===true,pending=p.pending_kbs?.includes(plan.kb)===true;return {...base,event_id:eid,received_at:received,observation:installed&&pending?'CONTRADICTORY_KB_REPORT':installed?'KB_LISTED_IN_QFE_REPORT':pending?'KB_LISTED_PENDING_IN_LOCAL_CATALOG':'KB_NOT_LISTED_IN_BOUNDED_REPORT',receipt_window:received<plan.end_at?'DURING_PROPOSED_WINDOW':'AFTER_PROPOSED_WINDOW'}}catch{return base}
}
export function validatePendingEvidence(rows,tenant,id,kb){
 if(!Array.isArray(rows)||rows.length>1)fail('PLAN_DATABASE_UNCONFIRMED');
 if(!rows.length)fail('PLAN_NOT_FOUND');
 const row=rows[0];
 if(row.tenant_id!==tenant||row.device_id!==id)fail('PLAN_DATABASE_UNCONFIRMED');
 const age=safeInt(row.age_us),eid=eventId(row.event_id);
 if(![0,false,'0'].includes(row.agent_token_revoked)||!eid||row.event_tenant!==tenant||row.event_device!==id||![1,true,'1'].includes(row.sanitized)||age===null||age<0||age>MAX_AGE_US)fail('PLAN_EVIDENCE_UNVERIFIED');
 let p=row.payload;
 try{if(typeof p==='string'){if(Buffer.byteLength(p)>262144)fail('PLAN_EVIDENCE_UNVERIFIED');p=JSON.parse(p)}if(!obj(p)||Object.hasOwn(p,'error')||Object.hasOwn(p,'text'))fail('PLAN_EVIDENCE_UNVERIFIED');const normalized=normalizeUpdates(p);if(normalized.pending_state!=='LOCAL_CATALOG_OBSERVATION'||normalized.pending_count<=0||!normalized.pending_kbs?.includes(kb))fail('PLAN_EVIDENCE_UNVERIFIED')}catch{fail('PLAN_EVIDENCE_UNVERIFIED')}
 return eid;
}
const recordKeys=['id','tenant_id','device_id','kb','start_at','end_at','reason','revision','state','history'];
const historyKeys=['action','actor_id','at','evidence_event_id'];
export function validateRecord(r,tenant,id){
 if(!exact(r,recordKeys)||r.id!==id||r.tenant_id!==tenant||!uuid(id)||!uuid(tenant)||!deviceId(r.device_id)||!kbId(r.kb)||!iso(r.start_at)||!iso(r.end_at)||!reason(r.reason)||!states.includes(r.state)||!Array.isArray(r.history)||!Number.isInteger(r.revision)||r.revision!==r.history.length||r.revision<1||r.revision>3)fail('PLAN_DATABASE_UNCONFIRMED');
 const duration=Date.parse(r.end_at)-Date.parse(r.start_at);
 if(duration<15*60000||duration>8*3600000)fail('PLAN_DATABASE_UNCONFIRMED');
 let prev=null,expected='DRAFT';
 for(let i=0;i<r.history.length;i++){
  const h=r.history[i];
  if(!exact(h,historyKeys)||!actions.includes(h.action)||actorId(h.actor_id)!==h.actor_id||!iso(h.at)||prev&&h.at<prev.at)fail('PLAN_DATABASE_UNCONFIRMED');
  if(i===0){if(h.action!=='CREATE'||!eventId(h.evidence_event_id)||h.at>=r.start_at||Date.parse(r.end_at)>Date.parse(h.at)+90*DAY)fail('PLAN_DATABASE_UNCONFIRMED')}
  else if(h.action==='REVIEW'){if(expected!=='DRAFT'||h.actor_id===r.history[0].actor_id||!eventId(h.evidence_event_id)||h.at>=r.start_at)fail('PLAN_DATABASE_UNCONFIRMED');expected='REVIEWED'}
  else if(h.action==='CANCEL'){if(expected==='CANCELLED'||h.evidence_event_id!==null)fail('PLAN_DATABASE_UNCONFIRMED');expected='CANCELLED'}
  else fail('PLAN_DATABASE_UNCONFIRMED');
  prev=h;
 }
 if(expected!==r.state)fail('PLAN_DATABASE_UNCONFIRMED');
 return r;
}
export function projectPlan(r,now){
 validateRecord(r,r.tenant_id,r.id);
 if(!iso(now))fail('PLAN_DATABASE_UNCONFIRMED');
 return {...r,window_state:now<r.start_at?'UPCOMING':now<r.end_at?'ACTIVE':'EXPIRED',execution_state:'NOT_TRIGGERED',execution_authorized:false,installation_verified:false,source:'HISTORICAL_LOCAL_CATALOG_OBSERVATION',allowed_actions:r.state==='CANCELLED'?[]:r.state==='DRAFT'&&now<r.start_at?['REVIEW','CANCEL']:['CANCEL']};
}
function readRow(row,tenant,id){
 if(row?.setting_key!==key(tenant,id))fail('PLAN_DATABASE_UNCONFIRMED');
 let r=row.setting_value;
 try{if(typeof r==='string'){if(Buffer.byteLength(r)>8192)fail('PLAN_DATABASE_UNCONFIRMED');r=JSON.parse(r)}}catch{fail('PLAN_DATABASE_UNCONFIRMED')}
 return validateRecord(r,tenant,id);
}
function rowsOf(result){if(!Array.isArray(result))fail('PLAN_DATABASE_UNCONFIRMED');return result}
function affected(result){if(!result||![0,1].includes(result.affectedRows))fail('PLAN_DATABASE_UNCONFIRMED');return result.affectedRows}
const sameDraft=(r,d,a)=>r.history[0].actor_id===a&&['device_id','kb','start_at','end_at','reason'].every(k=>r[k]===d[k]);
export function createPlanStore(db){
 // Each store operation captures one pool generation and fails closed if it changes.
 const session=()=>{
  const pool=db.getPool();
  const current=()=>db.isMysqlConnected()&&db.getPool()===pool&&pool?.query;
  if(!current())fail('PLAN_DATABASE_UNCONFIRMED');
  const query=async(sql,params=[])=>{if(!current())fail('PLAN_DATABASE_UNCONFIRMED');const result=await pool.query(sql,params);if(!current()||!Array.isArray(result)||result.length<1)fail('PLAN_DATABASE_UNCONFIRMED');return result[0]};
  const clock=async()=>{const r=rowsOf(await query(SQL.clock));if(r.length!==1||typeof r[0].now_utc!=='string')fail('PLAN_DATABASE_UNCONFIRMED');const now=r[0].now_utc.replace(/(\.\d{3})\d{3}Z$/,'$1Z');if(!iso(now))fail('PLAN_DATABASE_UNCONFIRMED');return now};
  const get=async(t,id)=>{const r=rowsOf(await query(SQL.get,[key(t,id)]));if(r.length>1)fail('PLAN_DATABASE_UNCONFIRMED');return r.length?readRow(r[0],t,id):null};
  const evidence=async(t,d,k)=>validatePendingEvidence(rowsOf(await query(SQL.evidence,[t,d])),t,d,k);
  return {query,clock,get,evidence};
 };
 return Object.freeze({
  async list(principal,options){const {tenant}=authorize(principal),{limit,after}=parsePlanPage(options),s=session(),pre=prefix(tenant);const rows=rowsOf(await s.query(SQL.list,[pre+'%',pre+after,limit+1]));if(rows.length>limit+1)fail('PLAN_DATABASE_UNCONFIRMED');let last=pre+after;const records=rows.map(row=>{if(typeof row?.setting_key!=='string'||!row.setting_key.startsWith(pre)||row.setting_key<=last)fail('PLAN_DATABASE_UNCONFIRMED');last=row.setting_key;return readRow(row,tenant,row.setting_key.slice(pre.length))});const now=await s.clock();return {items:records.slice(0,limit).map(r=>projectPlan(r,now)),next_cursor:records.length>limit?records[limit-1].id:null,execution_authorized:false};},
  async get(principal,id){const {tenant}=authorize(principal);if(!uuid(id))fail('PLAN_INVALID');const s=session(),r=await s.get(tenant,id);if(!r)fail('PLAN_NOT_FOUND');return projectPlan(r,await s.clock());},
  async observation(principal,id){const {tenant}=authorize(principal);if(!uuid(id))fail('PLAN_INVALID');const s=session(),r=await s.get(tenant,id);if(!r)fail('PLAN_NOT_FOUND');return projectPatchObservation(r,r.state==='REVIEWED'?await s.query(PATCH_OBSERVATION_SQL,[tenant,r.device_id]):[]);},
  async create(principal,body){const {tenant,actor}=authorize(principal,'CREATE'),d=validateDraft(body),s=session(),id=d.request_id;const previous=await s.get(tenant,id);if(previous){if(!sameDraft(previous,d,actor))fail('PLAN_CONFLICT');return projectPlan(previous,await s.clock())}const evidence=await s.evidence(tenant,d.device_id,d.kb),now=await s.clock();validateWindow(d,now);const r={id,tenant_id:tenant,device_id:d.device_id,kb:d.kb,start_at:d.start_at,end_at:d.end_at,reason:d.reason,revision:1,state:'DRAFT',history:[{action:'CREATE',actor_id:actor,at:now,evidence_event_id:evidence}]};validateRecord(r,tenant,id);
   try{if(affected(await s.query(SQL.insert,[key(tenant,id),JSON.stringify(r),d.start_at]))!==1)fail('PLAN_CONFLICT')}catch(e){if(e?.code!=='ER_DUP_ENTRY')throw e;const found=await s.get(tenant,id);if(!found||!sameDraft(found,d,actor))fail('PLAN_CONFLICT');return projectPlan(found,await s.clock())}return projectPlan(r,now);
  },
  async transition(principal,id,action,body){if(!['REVIEW','CANCEL'].includes(action)||!uuid(id)||!exact(body,['expected_revision'])||!Number.isInteger(body.expected_revision)||body.expected_revision<1||body.expected_revision>3)fail('PLAN_INVALID');const {tenant,actor}=authorize(principal,action),s=session(),r=await s.get(tenant,id);if(!r)fail('PLAN_NOT_FOUND');const last=r.history.at(-1);
   if(r.revision===body.expected_revision+1&&last.action===action&&last.actor_id===actor)return projectPlan(r,await s.clock());
   if(r.revision!==body.expected_revision||r.state==='CANCELLED'||action==='REVIEW'&&r.state!=='DRAFT')fail('PLAN_CONFLICT');
   if(action==='REVIEW'&&r.history[0].actor_id===actor)fail('PLAN_REVIEW_SEPARATION_REQUIRED');
   const evidence=action==='REVIEW'?await s.evidence(tenant,r.device_id,r.kb):null,now=await s.clock();
   if(action==='REVIEW'&&now>=r.start_at)fail('PLAN_CONFLICT');
   const next={...r,revision:r.revision+1,state:action==='REVIEW'?'REVIEWED':'CANCELLED',history:[...r.history,{action,actor_id:actor,at:now,evidence_event_id:evidence}]};validateRecord(next,tenant,id);
   if(affected(await s.query(action==='REVIEW'?SQL.review:SQL.change,[JSON.stringify(next),key(tenant,id),r.revision,r.state,...(action==='REVIEW'?[r.start_at]:[])]))!==1)fail('PLAN_CONFLICT');return projectPlan(next,now);
  }
 });
}
const statusFor=code=>['PLAN_INVALID','PLAN_INVALID_WINDOW'].includes(code)?400:['PLAN_SCOPE_DENIED','PLAN_REVIEW_SEPARATION_REQUIRED'].includes(code)?403:code==='PLAN_NOT_FOUND'?404:['PLAN_CONFLICT','PLAN_EVIDENCE_UNVERIFIED'].includes(code)?409:503;
export function registerPatchMaintenanceRoutes(app,db){
 const store=createPlanStore(db),root='/api/v1/patch-maintenance/plans';
 const wrap=(handler,mutation=false)=>async(req,res)=>{res.set('Cache-Control','no-store');try{if(mutation&&(!req.is('application/json')||Object.keys(req.query||{}).length))fail('PLAN_INVALID');return res.json(await handler(req))}catch(e){const status=statusFor(e?.message);return res.status(status).json({error:status===503?'PLAN_DATABASE_UNCONFIRMED':e.message})}};
 app.get(root,wrap(req=>store.list(req.user,req.query)));
 app.get(root+'/:id',wrap(req=>{if(Object.keys(req.query||{}).length)fail('PLAN_INVALID');return store.get(req.user,req.params.id)}));
 app.get(root+'/:id/observations',wrap(req=>{if(Object.keys(req.query||{}).length)fail('PLAN_INVALID');return store.observation(req.user,req.params.id)}));
 app.post(root,wrap(req=>store.create(req.user,req.body),true));
 app.post(root+'/:id/review',wrap(req=>store.transition(req.user,req.params.id,'REVIEW',req.body),true));
 app.post(root+'/:id/cancel',wrap(req=>store.transition(req.user,req.params.id,'CANCEL',req.body),true));
}
