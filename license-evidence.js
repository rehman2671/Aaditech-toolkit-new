// Historical local SPP observations; never a legal entitlement attestation.
export const LICENSE_EVIDENCE_SQL = `SELECT d.id AS device_id,d.tenant_id,d.hostname,d.agent_token_revoked,
 e.id AS event_id,e.tenant_id AS event_tenant_id,e.device_id AS event_device_id,
 e.sanitized,e.payload,e.captured_at AS received_at
 FROM devices d LEFT JOIN events e ON e.id=(SELECT x.id FROM events x
 WHERE x.tenant_id=d.tenant_id AND x.device_id=d.id AND x.kind='licenses'
 ORDER BY x.captured_at DESC,x.id DESC LIMIT 1)
 WHERE d.tenant_id=? ORDER BY d.id LIMIT ? OFFSET ?`;
const MAX_EXPORT=500, MAX_PRODUCTS=1000;
const states=['UNLICENSED_REPORTED','ACTIVATED_REPORTED','INITIAL_GRACE_REPORTED','ADDITIONAL_GRACE_REPORTED','NON_GENUINE_GRACE_REPORTED','NOTIFICATION_REPORTED','EXTENDED_GRACE_REPORTED'];
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const unknown=(status='UNKNOWN')=>({status,product_count:null,status_counts:null});
function receipt(value){
 if(!(value instanceof Date)&&(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)))return null;
 const d=new Date(value);return Number.isFinite(d.getTime())?d.toISOString():null;
}
export function normalizeActivationFamily(value){
 if(!object(value))return unknown('INVALID_REPORT');
 if(value.query_status==='UNAVAILABLE'&&value.product_count===null&&value.status_counts===null)return unknown('QUERY_UNAVAILABLE');
 if(value.query_status!=='OK'||!Number.isSafeInteger(value.product_count)||value.product_count<0||value.product_count>MAX_PRODUCTS||!Array.isArray(value.status_counts)||value.status_counts.length!==7||value.status_counts.some(n=>!Number.isSafeInteger(n)||n<0||n>MAX_PRODUCTS)||value.status_counts.reduce((a,b)=>a+b,0)!==value.product_count)return unknown('INVALID_REPORT');
 const counts=[...value.status_counts];
 const observed=counts.flatMap((n,i)=>n?[i]:[]);
 return {status:observed.length===0?'NO_MATCHING_SPP_PRODUCTS':observed.length===1?states[observed[0]]:'MIXED_REPORTED',product_count:value.product_count,status_counts:counts};
}
export function normalizeLicenseEvidence(row,tenantId){
 if(!object(row)||typeof tenantId!=='string'||!tenantId.trim()||row.tenant_id!==tenantId||typeof row.device_id!=='string'||!row.device_id||typeof row.hostname!=='string'||!row.hostname.trim()||row.hostname.length>128)throw Error('LICENSE_OWNER_MISMATCH');
 const output=(evidence_status,received_at=null,windows=unknown(),office=unknown())=>({device_id:row.device_id,hostname:row.hostname,evidence_status,received_at,source:'historical_windows_spp_observation',windows_status:windows.status,office_status:office.status,windows,office,windows_ok:null,office_ok:null,windows_key_last5:null,office_key_last5:null,compliance_status:'UNVERIFIED',compliance_verified:false});
 if(![0,false,'0'].includes(row.agent_token_revoked))return output('CREDENTIAL_NOT_ACTIVE');
 if(row.event_id==null)return output('NOT_REPORTED');
 if(row.event_tenant_id!==tenantId||row.event_device_id!==row.device_id)throw Error('LICENSE_OWNER_MISMATCH');
 const at=receipt(row.received_at);
 if(!at||![1,true,'1'].includes(row.sanitized))return output('INVALID_REPORT',at);
 let p=row.payload;
 try{if(typeof p==='string'){if(Buffer.byteLength(p)>16384)return output('INVALID_REPORT',at);p=JSON.parse(p)}}catch{return output('INVALID_REPORT',at)}
 if(!object(p))return output('INVALID_REPORT',at);
 // Old partial-key reports are not activation observations; never return keys.
 if(p.schema_version===undefined&&('windows_key_last5' in p||'office_keys_last5' in p))return output('LEGACY_KEY_ONLY_REPORT',at);
 if(p.schema_version!==1||p.source!=='WINDOWS_SPP')return output('INVALID_REPORT',at);
 const windows=normalizeActivationFamily(p.windows),office=normalizeActivationFamily(p.office);
 if(windows.status==='INVALID_REPORT'||office.status==='INVALID_REPORT')return output('INVALID_REPORT',at);
 const status=windows.status==='QUERY_UNAVAILABLE'&&office.status==='QUERY_UNAVAILABLE'?'QUERY_UNAVAILABLE':windows.status==='QUERY_UNAVAILABLE'||office.status==='QUERY_UNAVAILABLE'?'PARTIAL_AGENT_REPORT':'AGENT_REPORTED';
 return output(status,at,windows,office);
}
export function parseLicensePage(query={}){
 if(!object(query))throw Error('INVALID_LICENSE_QUERY');
 const {limit='50',offset='0'}=query;
 if(typeof limit!=='string'||typeof offset!=='string'||!/^[1-9]\d{0,2}$/.test(limit)||!/^(?:0|[1-9]\d{0,6})$/.test(offset)||Number(limit)>200||Number(offset)>1000000)throw Error('INVALID_LICENSE_QUERY');
 return {limit:Number(limit),offset:Number(offset)};
}
function normalizeRows(rows,tenantId,max){
 if(!Array.isArray(rows)||rows.length>max)throw Error('LICENSE_UNCONFIRMED');
 const seen=new Set();return rows.map(row=>{const item=normalizeLicenseEvidence(row,tenantId);if(seen.has(item.device_id))throw Error('LICENSE_UNCONFIRMED');seen.add(item.device_id);return item});
}
export function buildLicensePage(rows,tenantId,{limit,offset}){
 const items=normalizeRows(rows,tenantId,limit+1),compliance=items.slice(0,limit);
 return {compliance,limit,offset,next_offset:items.length>limit?offset+limit:null,reporting_devices:compliance.filter(x=>['AGENT_REPORTED','PARTIAL_AGENT_REPORT'].includes(x.evidence_status)).length,compliance_verified:false,source:'historical_windows_spp_observation'};
}
export function licenseCsv(rows,tenantId,csvRow){
 if(!Array.isArray(rows)||rows.length>MAX_EXPORT)throw Error('LICENSE_EXPORT_LIMIT');
 const items=normalizeRows(rows,tenantId,MAX_EXPORT);
 let csv='Hostname,WindowsStatus,OfficeStatus,Compliant,EvidenceStatus,ReceivedAt,WindowsProductCount,OfficeProductCount\n';
 for(const x of items)csv+=csvRow([x.hostname,x.windows_status,x.office_status,'UNKNOWN',x.evidence_status,x.received_at,x.windows.product_count,x.office.product_count]);
 return csv;
}
export function registerLicenseEvidenceRoutes(app,db,csvRow,requireRole){
 const admin=requireRole(['SUPER_ADMIN']);
 app.get(['/api/v1/license/compliance','/api/license/compliance'],admin,async(req,res)=>{
  const tenant=req.user?.tenant_id;if(!tenant)return res.status(403).json({error:'TENANT_REQUIRED'});
  let page;try{page=parseLicensePage(req.query)}catch{return res.status(400).json({error:'INVALID_LICENSE_QUERY'})}
  try{return res.set('Cache-Control','no-store').json(buildLicensePage(await db.getLicenseEvidenceRows(tenant,page.limit+1,page.offset),tenant,page))}catch{return res.status(503).json({error:'LICENSE_EVIDENCE_UNAVAILABLE'})}
 });
 app.get(['/api/v1/license/export','/api/license/export'],admin,async(req,res)=>{
  const tenant=req.user?.tenant_id;if(!tenant)return res.status(403).json({error:'TENANT_REQUIRED'});
  try{const csv=licenseCsv(await db.getLicenseEvidenceRows(tenant,MAX_EXPORT+1,0),tenant,csvRow);return res.set('Cache-Control','no-store').set('Content-Type','text/csv').set('Content-Disposition','attachment; filename="license_compliance.csv"').send(csv)}catch(e){if(e.message==='LICENSE_EXPORT_LIMIT')return res.status(413).json({error:e.message,detail:'Export supports at most 500 devices; use paginated evidence.'});return res.status(503).json({error:'LICENSE_EVIDENCE_UNAVAILABLE'})}
 });
}
