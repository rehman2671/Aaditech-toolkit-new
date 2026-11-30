import {randomUUID} from 'node:crypto';
import {operationsScope} from './operations-center.js';
import {buildInventoryResponse} from './software-inventory.js';

const MAX_RULES=200, MAX_AGE_MS=24*60*60*1000;
const fail=(code,status=400)=>{throw Object.assign(Error(code),{httpStatus:status})};
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const key=x=>x.trim().toLowerCase();
const clean=(x,max)=>{if(typeof x!=='string'||!x.trim()||x.length>max||/[\x00-\x1f\x7f]/.test(x))fail('INVALID_SOFTWARE_RULE');return x.trim()};
export function validateSoftwarePolicy(body){
 if(!object(body)||Object.keys(body).some(k=>!['revision','rules'].includes(k))||!Number.isSafeInteger(body.revision)||body.revision<0||!Array.isArray(body.rules)||body.rules.length>MAX_RULES)fail('INVALID_SOFTWARE_POLICY');
 const seen=new Set();
 const rules=body.rules.map(r=>{
  if(!object(r)||Object.keys(r).some(k=>!['name','publisher','version','decision','required','enabled'].includes(k))||!['allow','block'].includes(r.decision)||typeof r.required!=='boolean'||typeof r.enabled!=='boolean'||r.required&&r.decision!=='allow')fail('INVALID_SOFTWARE_RULE');
  const rule={name:clean(r.name,512),publisher:clean(r.publisher,512),version:r.version===null?null:clean(r.version,256),decision:r.decision,required:r.required,enabled:r.enabled};
  const identity=JSON.stringify([key(rule.name),key(rule.publisher),rule.version===null?null:key(rule.version)]);
  if(seen.has(identity))fail('DUPLICATE_SOFTWARE_RULE');seen.add(identity);return rule;
 });
 return {revision:body.revision,rules};
}
const matches=(r,a)=>key(r.name)===key(a.DisplayName)&&typeof a.Publisher==='string'&&key(r.publisher)===key(a.Publisher)&&(r.version===null||typeof a.DisplayVersion==='string'&&key(r.version)===key(a.DisplayVersion));
export function evaluateSoftwarePolicy(policy,inventory,{now=Date.now()}={}){
 const rules=policy.rules.filter(r=>r.enabled), configured=policy.revision>0;
 const devices=inventory.results.map(device=>{
  const at=Date.parse(device.received_at), age=now-at;
  const evidence=device.evidence_status!=='AGENT_REPORTED'?device.evidence_status:!Number.isFinite(at)||age < -60000?'INVALID_REPORT':age>MAX_AGE_MS?'STALE_REPORT':'AGENT_REPORTED';
  const evaluated=configured&&evidence==='AGENT_REPORTED';
  const apps=device.apps.map(a=>{const applicable=evaluated?rules.filter(r=>matches(r,a)):[];return {...a,policy_status:!evaluated?'NOT_EVALUATED':applicable.some(r=>r.decision==='block')?'BLOCKED':applicable.some(r=>r.decision==='allow')?'APPROVED':'NOT_ALLOWLISTED'}});
  const missing=evaluated?rules.filter(r=>r.required&&r.decision==='allow'&&!apps.some(a=>matches(r,a))).map(({name,publisher,version})=>({name,publisher,version})):[];
  const counts={approved:apps.filter(a=>a.policy_status==='APPROVED').length,blocked:apps.filter(a=>a.policy_status==='BLOCKED').length,not_allowlisted:apps.filter(a=>a.policy_status==='NOT_ALLOWLISTED').length,missing_required:missing.length};
  return {device_id:device.device_id,hostname:device.hostname,received_at:device.received_at,evidence_status:evidence,policy_status:!configured?'NOT_CONFIGURED':!evaluated?'NOT_EVALUATED':counts.blocked+counts.not_allowlisted+counts.missing_required?'REVIEW_REQUIRED':'MATCHES_REPORTED_INVENTORY',counts,apps,missing_required:missing};
 });
 return {mode:'DETECTION_ONLY',enforcement_active:false,installation_verified:false,policy_revision:policy.revision,generated_at:new Date(now).toISOString(),max_report_age_hours:24,limit:inventory.limit,offset:inventory.offset,next_offset:inventory.next_offset,complete_fleet:inventory.complete_fleet,summary:{devices:devices.length,evaluated:devices.filter(d=>['REVIEW_REQUIRED','MATCHES_REPORTED_INVENTORY'].includes(d.policy_status)).length,review_required:devices.filter(d=>d.policy_status==='REVIEW_REQUIRED').length,not_evaluated:devices.filter(d=>['NOT_EVALUATED','NOT_CONFIGURED'].includes(d.policy_status)).length},devices};
}

export function createSoftwarePolicyStore(db){
 const pool=()=>{if(!db.isMysqlConnected())fail('SOFTWARE_POLICY_DATABASE_UNAVAILABLE',503);return db.getPool()};
 const decode=row=>{if(!row)return {revision:0,rules:[],updated_at:null};let rules;try{rules=typeof row.rules==='string'?JSON.parse(row.rules):row.rules;return {...validateSoftwarePolicy({revision:row.revision,rules}),updated_at:row.updated_at}}catch{fail('SOFTWARE_POLICY_INVALID_STORED_DATA',503)}};
 return {
  async read(tenant){const [rows]=await pool().query('SELECT revision,rules,updated_at FROM operations_software_policies WHERE tenant_id=?',[tenant]);return decode(rows[0])},
  async history(tenant){const [rows]=await pool().query('SELECT revision,actor_id,rule_count,created_at FROM operations_software_policy_events WHERE tenant_id=? ORDER BY revision DESC LIMIT 20',[tenant]);return rows},
  async save(tenant,actor,body){const value=validateSoftwarePolicy(body),c=await pool().getConnection();try{
   await c.beginTransaction();
   // Acquire an exclusive row lock even for an existing policy. INSERT IGNORE
   // can retain shared duplicate-key locks in two transactions, then deadlock
   // when both promote to FOR UPDATE. The no-op update serializes that path.
   await c.query("INSERT INTO operations_software_policies (tenant_id,revision,rules) VALUES (?,0,JSON_ARRAY()) ON DUPLICATE KEY UPDATE revision=operations_software_policies.revision",[tenant]);
   const [rows]=await c.query('SELECT revision FROM operations_software_policies WHERE tenant_id=? FOR UPDATE',[tenant]);
   if(rows[0]?.revision!==value.revision)fail('SOFTWARE_POLICY_REVISION_CONFLICT',409);
   const revision=value.revision+1,encoded=JSON.stringify(value.rules);
   await c.query('UPDATE operations_software_policies SET rules=?,revision=?,updated_at=NOW(3) WHERE tenant_id=?',[encoded,revision,tenant]);
   await c.query('INSERT INTO operations_software_policy_events (id,tenant_id,revision,actor_id,rule_count,rules) VALUES (?,?,?,?,?,?)',[randomUUID(),tenant,revision,actor,value.rules.length,encoded]);
   await c.commit();return {revision,rules:value.rules};
  }catch(e){await c.rollback();throw e}finally{c.release()}},
  async inventory(tenant,limit,offset){
   const rows=await db.getSoftwareInventoryRows(tenant,limit+1,offset);
   // A historical snapshot alone cannot attest an active enrolled device.
   const guarded=rows.map(r=>({...r,...(![true,1,'1'].includes(r.credential_active)?{agent_token_revoked:true}:{})}));
   return buildInventoryResponse(guarded,tenant,{limit,offset});
  }
 };
}
export function registerSoftwarePolicyRoutes(app,db){
 const store=createSoftwarePolicyStore(db);
 const wrap=(write,fn)=>async(req,res)=>{try{const t=operationsScope(req.user,write);res.set('Cache-Control','no-store');await fn(req,res,t)}catch(e){res.status(e.httpStatus||503).json({error:e.httpStatus?e.message:'SOFTWARE_POLICY_UNAVAILABLE'})}};
 app.get('/api/v1/operations/software-policy',wrap(false,async(req,res,t)=>{const [p,history]=await Promise.all([store.read(t),store.history(t)]);res.json({...p,mode:'DETECTION_ONLY',enforcement_active:false,history})}));
 app.put('/api/v1/operations/software-policy',wrap(true,async(req,res,t)=>res.json({...await store.save(t,String(req.user.id),req.body),mode:'DETECTION_ONLY',enforcement_active:false})));
 app.get('/api/v1/operations/software-policy/evaluation',wrap(false,async(req,res,t)=>{
  const {limit='10',offset='0'}=req.query;
  if(Object.keys(req.query).some(k=>!['limit','offset'].includes(k))||typeof limit!=='string'||!/^\d{1,2}$/.test(limit)||Number(limit)<1||Number(limit)>20||typeof offset!=='string'||!/^\d{1,7}$/.test(offset)||Number(offset)>1000000)fail('INVALID_SOFTWARE_POLICY_PAGE');
  const [policy,inventory]=await Promise.all([store.read(t),store.inventory(t,Number(limit),Number(offset))]);
  res.json(evaluateSoftwarePolicy(policy,inventory));
 }));
 return store;
}
