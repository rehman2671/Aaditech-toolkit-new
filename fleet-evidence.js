// Historical, server-received endpoint observations; not current-state attestation.
export const KINDS=Object.freeze(['hardware','diskhealth','updatecompliance','health']);
export const FLEET_EVIDENCE_SQL=`SELECT d.id AS device_id,d.tenant_id,d.hostname,d.agent_token_revoked,d.last_seen_at,
 ${KINDS.map((k,i)=>`e${i}.id AS ${k}_id,e${i}.tenant_id AS ${k}_tenant,e${i}.device_id AS ${k}_device,e${i}.sanitized AS ${k}_sanitized,e${i}.payload AS ${k}_payload,e${i}.captured_at AS ${k}_received`).join(',\n ')}
 FROM devices d ${KINDS.map((k,i)=>`LEFT JOIN events e${i} ON e${i}.id=(SELECT x.id FROM events x WHERE x.tenant_id=d.tenant_id AND x.device_id=d.id AND x.kind='${k}' ORDER BY x.captured_at DESC,x.id DESC LIMIT 1)`).join('\n ')}
 WHERE d.tenant_id=? ORDER BY d.id LIMIT ? OFFSET ?`;
const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const text=(v,n=128)=>typeof v==='string'&&v.trim()&&v.length<=n&&!/[\u0000-\u001f\u007f]/.test(v)?v.trim():null;
const num=(v,min,max,integer=false)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max&&(!integer||Number.isInteger(v))?v:null;
const bool=v=>typeof v==='boolean'?v:null;
const count=v=>num(v,0,100000,true);
const items=(v,n)=>Array.isArray(v)&&v.length<=n&&v.every(obj)?v:null;
const choice=(v,values)=>values.includes(v)?v:null;
const date=v=>{if(!(v instanceof Date)&&!(typeof v==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(v)))return null;const d=new Date(v);return Number.isFinite(d.getTime())?d.toISOString():null};
const kb=v=>typeof v==='string'&&/^KB[0-9]{4,10}$/i.test(v)?v.toUpperCase():null;
function arrayOfKB(v,limit){if(!Array.isArray(v)||v.length>limit)return null;const a=v.map(kb);return a.every(Boolean)&&new Set(a).size===a.length?a:null}
export function normalizeHardware(p){
 const disks=items(p.disks,32), b=obj(p.battery)?p.battery:{};
 const capacity=p.schema_version===2?num(b.designed_mwh,1,1000000):null,full=p.schema_version===2?num(b.current_mwh,0,1000000):null;
 return {manufacturer:text(p.manufacturer),model:text(p.model),bios_version:text(p.bios_version),cpu:text(p.cpu,256),cores:num(p.cores,1,4096,true),logical_cores:num(p.logical_cores,1,8192,true),ram_total_gb:num(p.ram_total_gb,0.01,65536),gpu:text(p.gpu,256),os:text(p.os,256),os_version:text(p.os_version),disks:disks?.map(d=>({model:text(d.Model??d.model,256),size_gb:num(d.SizeGB??d.size_gb,0.01,1000000)}))??null,battery:{charge_percent:num(b.charge_percent,0,100),designed_mwh:capacity,current_mwh:full,wear_percent:capacity!==null&&full!==null&&full<=capacity?Math.round((1-full/capacity)*1000)/10:null},coverage:p.schema_version===2?'BOUNDED_COLLECTOR':'LEGACY_PARTIAL'};
}
export function normalizeDiskHealth(p){
 const disks=items(p.disks,32), logical=items(p.logical,32), failures=items(p.smart_failures,32);
 const reported=bool(p.predicted_failure);
 return {disks:disks?.map(d=>({name:text(d.Name,256),media_type:choice(d.MediaType,['HDD','SSD','SCM','Unknown','Unspecified']),size_gb:num(d.SizeGB,0.01,1000000),health:choice(d.HealthStatus,['Healthy','Warning','Unhealthy','Unknown']),wear_percent:num(d.WearPercent,0,100)}))??null,volumes:logical?.map(d=>{const total=num(d.SizeGB,0.01,1000000),free=num(d.FreeGB,0,1000000);return {drive:text(d.Drive,16),size_gb:total,free_gb:total!==null&&free!==null&&free<=total?free:null,free_percent:total!==null&&free!==null&&free<=total?Math.round(free/total*1000)/10:null}})??null,smart_observation:reported===true||failures?.length>0?'FAILURE_REPORTED':'NOT_VERIFIED',smart_failure_count:failures?.length>0?failures.length:null};
}
export function normalizeHealth(p){return {uptime_hours:num(p.uptime_hours,0,1000000),cpu_percent:num(p.cpu_percent,0,100),memory_percent:num(p.memory_percent,0,100),temperature_celsius:num(p.temperature_celsius,-40,150),reboot_observation:p.reboot_pending===true?'PENDING_REPORTED':'NOT_VERIFIED',stopped_automatic_services:items(p.critical_services_stopped,128)?.length??null};}
export function normalizeUpdates(p){
 const base={installed_kbs:null,installed_state:'NOT_VERIFIED',pending_kbs:null,pending_count:null,pending_state:'NOT_VERIFIED',catalog_source:'NOT_VERIFIED',deployment_state:'NOT_TRIGGERED',compliance_verified:false};
 if(p.schema_version!==2)return {...base,installed_state:'LEGACY_UNVERIFIED'};
 const installed=arrayOfKB(p.installed_kbs,40);
 if(installed&&['COMPLETE','TRUNCATED'].includes(p.installed_state)){base.installed_kbs=installed;base.installed_state=p.installed_state==='COMPLETE'?'QFE_QUERY_COMPLETE':'QFE_QUERY_TRUNCATED'}
 const pending=arrayOfKB(p.pending_kbs,40),n=count(p.pending_count);
 if(p.catalog_source==='WINDOWS_UPDATE_LOCAL_CATALOG'&&p.pending_state==='QUERY_SUCCEEDED'&&pending&&n!==null&&(n!==0||pending.length===0)){base.pending_kbs=pending;base.pending_count=n;base.pending_state='LOCAL_CATALOG_OBSERVATION';base.catalog_source=p.catalog_source}
 return base;
}
const normalizers={hardware:normalizeHardware,diskhealth:normalizeDiskHealth,updatecompliance:normalizeUpdates,health:normalizeHealth};
export function normalizeFleetRow(row,tenant){
 if(!obj(row)||typeof tenant!=='string'||!tenant||row.tenant_id!==tenant||!text(row.device_id,64)||!text(row.hostname,128))throw Error('FLEET_OWNER_MISMATCH');
 const seen=date(row.last_seen_at),age=seen===null?NaN:Date.now()-Date.parse(seen);
 const result={device_id:row.device_id,hostname:row.hostname,last_seen_at:seen,recent_checkin:[0,false,'0'].includes(row.agent_token_revoked)&&Number.isFinite(age)&&age>=0&&age<=600000,observations:{}};
 for(const k of KINDS){
  const item={status:'NOT_REPORTED',received_at:null,data:null};result.observations[k]=item;
  if(![0,false,'0'].includes(row.agent_token_revoked)){item.status='CREDENTIAL_NOT_ACTIVE';continue}
  if(row[k+'_id']==null)continue;
  if(row[k+'_tenant']!==tenant||row[k+'_device']!==row.device_id)throw Error('FLEET_OWNER_MISMATCH');
  item.received_at=date(row[k+'_received']);item.status='INVALID_REPORT';
  if(!item.received_at||![1,true,'1'].includes(row[k+'_sanitized']))continue;
  let p=row[k+'_payload'];try{if(typeof p==='string'){if(Buffer.byteLength(p)>262144)continue;p=JSON.parse(p)}if(!obj(p)||Object.hasOwn(p,'error')||Object.hasOwn(p,'text'))continue;const data=normalizers[k](p);if(Object.values(data).every(v=>v===null))continue;item.data=data;item.status='HISTORICAL_AGENT_REPORT'}catch{continue}
 }
 return result;
}
export function parseFleetPage(q={}){if(!obj(q)||Object.keys(q).some(k=>!['limit','offset'].includes(k)))throw Error('INVALID_FLEET_QUERY');const {limit='25',offset='0'}=q;if(typeof limit!=='string'||typeof offset!=='string'||!/^\d{1,2}$/.test(limit)||!/^\d{1,7}$/.test(offset)||+limit<1||+limit>50||+offset>1000000)throw Error('INVALID_FLEET_QUERY');return {limit:+limit,offset:+offset};}
export function buildFleetPage(rows,tenant,{limit,offset}){if(!Array.isArray(rows)||rows.length>limit+1)throw Error('FLEET_UNCONFIRMED');const seen=new Set();const all=rows.map(r=>{const n=normalizeFleetRow(r,tenant);if(seen.has(n.device_id))throw Error('FLEET_UNCONFIRMED');seen.add(n.device_id);return n});return {items:all.slice(0,limit),limit,offset,next_offset:all.length>limit?offset+limit:null,source:'HISTORICAL_AGENT_REPORTS',compliance_verified:false};}
export function fleetCSV(items,csvRow){let csv='Hostname,DeviceId,Collector,EvidenceStatus,ReceivedAt,ObservationJSON\n';for(const i of items)for(const k of KINDS){const o=i.observations[k];csv+=csvRow([i.hostname,i.device_id,k,o.status,o.received_at,o.data===null?null:JSON.stringify(o.data)]);if(Buffer.byteLength(csv)>8*1024*1024)throw Error('FLEET_EXPORT_LIMIT')}return csv}
export function registerFleetEvidenceRoutes(app,db,csvRow){
 for(const exportCsv of [false,true])app.get(exportCsv?'/api/v1/fleet/evidence/export':'/api/v1/fleet/evidence',async(req,res)=>{
  const tenant=req.user?.tenant_id;res.set('Cache-Control','no-store');if(typeof tenant!=='string'||!tenant)return res.status(403).json({error:'TENANT_REQUIRED'});
  let q;try{q=parseFleetPage(req.query)}catch{return res.status(400).json({error:'INVALID_FLEET_QUERY'})}
  try{const p=buildFleetPage(await db.getFleetEvidenceRows(tenant,q.limit+1,q.offset),tenant,q);if(!exportCsv)return res.json(p);return res.set('Content-Type','text/csv').set('Content-Disposition','attachment; filename="fleet_evidence_page.csv"').send(fleetCSV(p.items,csvRow))}catch(e){return res.status(e.message==='FLEET_EXPORT_LIMIT'?413:503).json({error:e.message==='FLEET_EXPORT_LIMIT'?'FLEET_EXPORT_LIMIT':'FLEET_EVIDENCE_UNAVAILABLE'})}
 });
}
// The normalized admin-only activation API is the sole public license-evidence
// projection. Do not return historical key-bearing payloads through generic logs.
export function redactRestrictedCollectorPayload(event){
 if(!obj(event)||typeof event.kind!=='string'||!['licenses','license_info'].includes(event.kind.trim().toLowerCase()))return event;
 return {...event,payload:{evidence_status:'RESTRICTED_COLLECTOR_PAYLOAD'}};
}
