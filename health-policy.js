// Policy-configurable advisory health score, derived from bounded historical
// observations. Never a safety, compliance, current credential or action verdict.
import {normalizeHardware} from './fleet-evidence.js';
export const COMPONENTS=Object.freeze(['cpu','memory','disk','battery','network','security']);
const err=code=>{throw Error(code)};
const plain=v=>v!==null&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype;
const exact=(v,keys)=>plain(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const device=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(v);
const num=(v,min,max)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
const integer=(v,min,max)=>num(v,min,max)&&Number.isSafeInteger(v);
const age=(v,max)=>typeof v==='string'&&/^\d{1,12}$/.test(v)?num(Number(v),0,max):num(v,0,max);
const clean=(v,max)=>typeof v==='string'&&v.trim()&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v);
const round=n=>Math.round(n*100)/100;
const key=t=>'tenant:'+t+':health-policy:v1';
export const RANGES=Object.freeze({'1h':{seconds:3600,bucket:60},'24h':{seconds:86400,bucket:1800},'7d':{seconds:604800,bucket:10800},'30d':{seconds:2592000,bucket:43200}});
export const SQL=Object.freeze({
 policy:'SELECT setting_key,setting_value FROM system_settings WHERE setting_key=? LIMIT 2',
 create:'INSERT INTO system_settings (setting_key,setting_value,updated_at) VALUES (?,?,UTC_TIMESTAMP(3))',
 update:"UPDATE system_settings SET setting_value=?,updated_at=UTC_TIMESTAMP(3) WHERE setting_key=? AND JSON_TYPE(JSON_EXTRACT(setting_value,'$.revision'))='INTEGER' AND JSON_EXTRACT(setting_value,'$.revision')=?",
 scores:`SELECT d.id AS device_id,d.tenant_id,d.hostname,d.agent_token_revoked, d.bitlocker_status,d.antivirus_status,d.firewall_status,
 CASE WHEN d.posture_reported_at<=NOW(3) THEN TIMESTAMPDIFF(SECOND,d.posture_reported_at,NOW(3)) ELSE NULL END AS security_age,
 CASE WHEN d.telemetry_reported_at<=NOW(3) THEN TIMESTAMPDIFF(SECOND,d.telemetry_reported_at,NOW(3)) ELSE NULL END AS telemetry_age,
 h.cpu_pct,h.ram_pct,h.disk_free_gb,h.net_latency_ms,CASE WHEN h.recorded_at<=NOW(3) THEN TIMESTAMPDIFF(SECOND,h.recorded_at,NOW(3)) ELSE NULL END AS metric_age,
 e.id AS battery_event_id,e.device_id AS battery_device,e.tenant_id AS battery_tenant,e.sanitized AS battery_sanitized,e.payload AS battery_payload,CASE WHEN e.captured_at<=NOW(3) THEN TIMESTAMPDIFF(SECOND,e.captured_at,NOW(3)) ELSE NULL END AS battery_age
 FROM devices d LEFT JOIN telemetry_history h ON h.device_id=d.id AND h.id=(SELECT x.id FROM telemetry_history x WHERE x.device_id=d.id ORDER BY x.recorded_at DESC,x.id DESC LIMIT 1)
 LEFT JOIN events e ON e.id=(SELECT x.id FROM events x WHERE x.tenant_id=d.tenant_id AND x.device_id=d.id AND x.kind='hardware' ORDER BY x.captured_at DESC,x.id DESC LIMIT 1)
 WHERE d.tenant_id=? ORDER BY d.id LIMIT ? OFFSET ?`,
 owner:'SELECT id,tenant_id,agent_token_revoked FROM devices WHERE tenant_id=? AND id=? LIMIT 2',
 // Bucket by server receipt age; a fixed range is chosen server-side. Each
 // average uses its own valid-sample denominator; gaps are not zero-filled.
 history:`SELECT FLOOR(TIMESTAMPDIFF(SECOND,h.recorded_at,NOW(3)) / ?) AS bucket_index,COUNT(*) AS row_count,
 ${[['cpu','cpu_pct',100],['memory','ram_pct',100],['disk','disk_free_gb',1000000],['network','net_latency_ms',3600000]].map(([a,c,m])=>`AVG(CASE WHEN h.${c} BETWEEN 0 AND ${m} THEN h.${c} ELSE NULL END) AS ${a}_avg,COUNT(CASE WHEN h.${c} BETWEEN 0 AND ${m} THEN 1 ELSE NULL END) AS ${a}_count`).join(',\n ')}
 FROM telemetry_history h INNER JOIN devices d ON d.id=h.device_id WHERE d.tenant_id=? AND d.id=? AND d.agent_token_revoked=0 AND h.recorded_at<=NOW(3) AND TIMESTAMPDIFF(SECOND,h.recorded_at,NOW(3)) < ? AND h.recorded_at>=DATE_SUB(NOW(3),INTERVAL ? SECOND) GROUP BY bucket_index ORDER BY bucket_index`
});
export function principalScope(p,write=false){if(!uuid(p?.tenant_id)||!['SUPER_ADMIN','OPERATOR','MONITORING'].includes(p.role)||write&&p.role!=='SUPER_ADMIN')err('HEALTH_SCOPE_DENIED');return p.tenant_id;}
export function validatePolicy(p){
 if(!exact(p,['weights','disk_target_gb','network_zero_ms'])||!exact(p.weights,COMPONENTS)||!COMPONENTS.every(k=>integer(p.weights[k],0,100))||COMPONENTS.reduce((n,k)=>n+p.weights[k],0)!==100||!integer(p.disk_target_gb,1,1000000)||!integer(p.network_zero_ms,1,3600000))err('HEALTH_POLICY_INVALID');
 return {weights:Object.fromEntries(COMPONENTS.map(k=>[k,p.weights[k]])),disk_target_gb:p.disk_target_gb,network_zero_ms:p.network_zero_ms};
}
export function validatePolicyWrite(body){if(!exact(body,['expected_revision','policy'])||!integer(body.expected_revision,0,2147483646))err('HEALTH_POLICY_INVALID');return {expected_revision:body.expected_revision,policy:validatePolicy(body.policy)};}
function readPolicy(rows,tenant){if(!Array.isArray(rows)||rows.length>1)err('HEALTH_DATABASE_UNCONFIRMED');if(!rows.length)return null;const r=rows[0];if(r.setting_key!==key(tenant))err('HEALTH_DATABASE_UNCONFIRMED');let v=r.setting_value;try{if(typeof v==='string'){if(Buffer.byteLength(v)>4096)throw Error();v=JSON.parse(v)}if(!exact(v,['revision','policy'])||!integer(v.revision,1,2147483647))throw Error();return {revision:v.revision,policy:validatePolicy(v.policy)}}catch{err('HEALTH_DATABASE_UNCONFIRMED')}}
const component=(value,score,source)=>({value,score:score===null?null:round(score),source:score===null?'NOT_REPORTED_OR_STALE':source});
export function scoreRow(row,tenant,policy){
 if(!row||row.tenant_id!==tenant||!device(row.device_id)||!clean(row.hostname,128))err('HEALTH_DATABASE_UNCONFIRMED');
 const active=[0,false,'0'].includes(row.agent_token_revoked), metrics=active&&age(row.telemetry_age,900)&&age(row.metric_age,900)&&Math.abs(Number(row.metric_age)-Number(row.telemetry_age))<=300;
 const measure=(v,max)=>metrics&&num(v,0,max)?v:null;
 const cpu=measure(row.cpu_pct,100),memory=measure(row.ram_pct,100),disk=measure(row.disk_free_gb,1000000),network=measure(row.net_latency_ms,3600000);
 let battery=null,security=null;
 if(row.battery_event_id!=null&&(row.battery_device!==row.device_id||row.battery_tenant!==tenant))err('HEALTH_DATABASE_UNCONFIRMED');
 if(active&&row.battery_event_id!=null&&age(row.battery_age,86400)&&[true,1,'1'].includes(row.battery_sanitized))try{let b=row.battery_payload;if(typeof b==='string'){if(Buffer.byteLength(b)>262144)throw Error();b=JSON.parse(b)}if(plain(b)&&!Object.hasOwn(b,'error')&&!Object.hasOwn(b,'text'))battery=normalizeHardware(b).battery.wear_percent;}catch{}
 if(active&&age(row.security_age,86400)&&['PROTECTED','ENCRYPTED','UNPROTECTED','SUSPENDED'].includes(row.bitlocker_status)&&['ACTIVE','INACTIVE','DISABLED'].includes(row.antivirus_status)&&['ENABLED','DISABLED'].includes(row.firewall_status))security=100*([['PROTECTED','ENCRYPTED'].includes(row.bitlocker_status),row.antivirus_status==='ACTIVE',row.firewall_status==='ENABLED'].filter(Boolean).length)/3;
 const p=policy?validatePolicy(policy):null;
 const c={cpu:component(cpu,cpu===null?null:100-cpu,'TELEMETRY_RECEIPT'),memory:component(memory,memory===null?null:100-memory,'TELEMETRY_RECEIPT'),disk:component(disk,disk===null||!p?null:Math.min(100,100*disk/p.disk_target_gb),'TELEMETRY_RECEIPT'),battery:component(battery,battery===null?null:100-battery,'HARDWARE_RECEIPT'),network:component(network,network===null||!p?null:Math.max(0,100*(1-network/p.network_zero_ms)),'TELEMETRY_RECEIPT'),security:component(security,security,'POSTURE_RECEIPT')};
 const missing=p?COMPONENTS.filter(k=>p.weights[k]>0&&c[k].score===null):[];
 for(const k of COMPONENTS)c[k]={...c[k],weight:p?.weights[k]??null,contribution:p&&p.weights[k]===0?0:p&&c[k].score!==null?round(c[k].score*p.weights[k]/100):null};
 const score=p&&active&&!missing.length?round(COMPONENTS.reduce((n,k)=>n+(p.weights[k]===0?0:c[k].score*p.weights[k]/100),0)):null;
 return {device_id:row.device_id,hostname:row.hostname,score,status:!active?'CREDENTIAL_NOT_ACTIVE':!p?'POLICY_NOT_CONFIGURED':score===null?'INSUFFICIENT_EVIDENCE':'HISTORICAL_ADVISORY',missing_components:missing,components:c,compliance_verified:false,execution_authorized:false};
}
function page(q){if(!plain(q)||Object.keys(q).some(k=>!['limit','offset'].includes(k)))err('HEALTH_QUERY_INVALID');const {limit='25',offset='0'}=q;if(typeof limit!=='string'||!/^(?:[1-9]|[1-4][0-9]|50)$/.test(limit)||typeof offset!=='string'||!/^(?:0|[1-9][0-9]{0,5}|1000000)$/.test(offset))err('HEALTH_QUERY_INVALID');return {limit:+limit,offset:+offset};}
function count(v){const n=typeof v==='string'&&/^(0|[1-9]\d{0,14})$/.test(v)?Number(v):v;if(!integer(n,0,Number.MAX_SAFE_INTEGER))err('HEALTH_DATABASE_UNCONFIRMED');return n;}
export function historyBuckets(rows,range){const r=Object.hasOwn(RANGES,range)?RANGES[range]:null;if(!r||!Array.isArray(rows)||rows.length>r.seconds/r.bucket)err('HEALTH_DATABASE_UNCONFIRMED');const map=new Map();for(const row of rows){const i=count(row.bucket_index),total=count(row.row_count);if(i>=r.seconds/r.bucket||map.has(i)||!total)err('HEALTH_DATABASE_UNCONFIRMED');const metrics={};for(const [k,max] of [['cpu',100],['memory',100],['disk',1000000],['network',3600000]]){const n=count(row[k+'_count']),raw=row[k+'_avg'],v=typeof raw==='string'&&/^\d+(?:\.\d+)?$/.test(raw)?Number(raw):raw;if(n>total||(!n&&raw!==null)||(n&&!num(v,0,max)))err('HEALTH_DATABASE_UNCONFIRMED');metrics[k]={average:n?round(v):null,sample_count:n}}map.set(i,{age_start_seconds:i*r.bucket,age_end_seconds:(i+1)*r.bucket,row_count:total,metrics})}return Array.from({length:r.seconds/r.bucket},(_,i)=>map.get(i)??{age_start_seconds:i*r.bucket,age_end_seconds:(i+1)*r.bucket,row_count:0,metrics:Object.fromEntries(['cpu','memory','disk','network'].map(k=>[k,{average:null,sample_count:0}]))}).reverse();}
export function createHealthStore(db){
 const session=()=>{const pool=db.getPool(),current=()=>db.isMysqlConnected()&&db.getPool()===pool&&pool?.query;if(!current())err('HEALTH_DATABASE_UNCONFIRMED');return async(sql,args)=>{if(!current())err('HEALTH_DATABASE_UNCONFIRMED');const r=await pool.query(sql,args);if(!current()||!Array.isArray(r)||!r.length)err('HEALTH_DATABASE_UNCONFIRMED');return r[0]}};
 const policy=async(q,t)=>readPolicy(await q(SQL.policy,[key(t)]),t);
 return {
 async getPolicy(p){const t=principalScope(p);return await policy(session(),t)??{revision:0,policy:null}},
 async setPolicy(p,body){const t=principalScope(p,true),v=validatePolicyWrite(body),q=session(),prior=await policy(q,t);if((prior?.revision??0)!==v.expected_revision)err('HEALTH_POLICY_CONFLICT');const next={revision:v.expected_revision+1,policy:v.policy};let result;try{result=await q(prior?SQL.update:SQL.create,prior?[JSON.stringify(next),key(t),v.expected_revision]:[key(t),JSON.stringify(next)])}catch(e){if(e.code==='ER_DUP_ENTRY')err('HEALTH_POLICY_CONFLICT');throw e}if(result?.affectedRows===0)err('HEALTH_POLICY_CONFLICT');if(result?.affectedRows!==1)err('HEALTH_DATABASE_UNCONFIRMED');return next},
 async scores(p,qry){const t=principalScope(p),{limit,offset}=page(qry),q=session(),pol=await policy(q,t),rows=await q(SQL.scores,[t,limit+1,offset]);if(!Array.isArray(rows)||rows.length>limit+1||new Set(rows.map(r=>r.device_id)).size!==rows.length)err('HEALTH_DATABASE_UNCONFIRMED');return {items:rows.slice(0,limit).map(r=>scoreRow(r,t,pol?.policy)),policy_revision:pol?.revision??0,limit,offset,next_offset:rows.length>limit?offset+limit:null,source:'HISTORICAL_ADVISORY_ONLY'}},
 async history(p,id,query){const t=principalScope(p);if(!device(id)||!exact(query,['range'])||typeof query.range!=='string'||!Object.hasOwn(RANGES,query.range))err('HEALTH_QUERY_INVALID');const q=session(),r=RANGES[query.range],owner=await q(SQL.owner,[t,id]);if(!Array.isArray(owner)||owner.length>1||owner.length&& (owner[0].id!==id||owner[0].tenant_id!==t))err('HEALTH_DATABASE_UNCONFIRMED');if(!owner.length)err('HEALTH_NOT_FOUND');if(![false,0,'0'].includes(owner[0].agent_token_revoked))err('HEALTH_NOT_FOUND');const rows=await q(SQL.history,[r.bucket,t,id,r.seconds,r.seconds]);return {device_id:id,range:query.range,bucket_seconds:r.bucket,source:'HISTORICAL_SERVER_RECEIPTS',buckets:historyBuckets(rows,query.range),compliance_verified:false}}
 };
}
export function registerHealthPolicyRoutes(app,db){const store=createHealthStore(db),wrap=(fn,write=false)=>async(req,res)=>{res.set('Cache-Control','no-store');try{if(write&&(!req.is('application/json')||Object.keys(req.query||{}).length))err('HEALTH_QUERY_INVALID');return res.json(await fn(req))}catch(e){const code=e.message,status=['HEALTH_QUERY_INVALID','HEALTH_POLICY_INVALID'].includes(code)?400:code==='HEALTH_SCOPE_DENIED'?403:code==='HEALTH_NOT_FOUND'?404:code==='HEALTH_POLICY_CONFLICT'?409:503;return res.status(status).json({error:status===503?'HEALTH_DATABASE_UNCONFIRMED':code})}};app.get('/api/v1/health-policy',wrap(req=>{if(Object.keys(req.query||{}).length)err('HEALTH_QUERY_INVALID');return store.getPolicy(req.user)}));app.put('/api/v1/health-policy',wrap(req=>store.setPolicy(req.user,req.body),true));app.get('/api/v1/health-scores',wrap(req=>store.scores(req.user,req.query)));app.get('/api/v1/health-history/:id',wrap(req=>store.history(req.user,req.params.id,req.query)));}
