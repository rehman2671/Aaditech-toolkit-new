// Installed software is collector evidence, never a running-process inference.
// Historical receipt time is not a device observation time or proof of current credentials.
export const MAX_SOFTWARE_APPS = 1000;
export const MAX_EXPORT_DEVICES = 500;
const MAX_RESPONSE_APPS=5000, MAX_EXPORT_BYTES=16*1024*1024;
export const SOFTWARE_INVENTORY_SQL = `SELECT d.id AS device_id,d.tenant_id,d.hostname,d.agent_token_revoked,(d.device_token_hash IS NOT NULL) AS credential_active,
 e.id AS event_id,e.tenant_id AS event_tenant_id,e.device_id AS event_device_id,
 e.sanitized,e.payload,e.captured_at AS received_at
 FROM devices d LEFT JOIN events e ON e.id=(SELECT x.id FROM events x
 WHERE x.tenant_id=d.tenant_id AND x.device_id=d.id AND x.kind='software'
 ORDER BY x.captured_at DESC,x.id DESC LIMIT 1)
 WHERE d.tenant_id=? ORDER BY d.id LIMIT ? OFFSET ?`;
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
function field(x,max){return typeof x==='string' && x.trim() && x.length<=max ? x.trim():null}
function receiptDate(x){
 if(!(x instanceof Date) && (typeof x!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(x)))return null;
 const d=new Date(x);return Number.isFinite(d.getTime())?d.toISOString():null;
}
export function parseInventoryQuery(query={}){
 const {q='',limit='50',offset='0'}=query;
 if(typeof q!=='string'||q.length>256||typeof limit!=='string'||typeof offset!=='string'||!/^\d{1,3}$/.test(limit)||!/^\d{1,7}$/.test(offset))throw Error('INVALID_INVENTORY_QUERY');
 const n=Number(limit),o=Number(offset);
 if(n<1||n>200||o>1000000)throw Error('INVALID_INVENTORY_QUERY');
 return {q:q.trim().toLowerCase(),limit:n,offset:o};
}
export function normalizeSoftwareInventory(row,tenantId){
 if(!object(row)||typeof tenantId!=='string'||!tenantId||row.tenant_id!==tenantId||typeof row.device_id!=='string'||!row.device_id||!field(row.hostname,128))throw Error('SOFTWARE_INVENTORY_OWNER_MISMATCH');
 const result={device_id:row.device_id,hostname:row.hostname,source:'installed_software_collector',evidence_status:'NOT_REPORTED',received_at:null,reported_count:null,apps:[]};
 if(![false,0,'0'].includes(row.agent_token_revoked))return {...result,evidence_status:'CREDENTIAL_NOT_ACTIVE'};
 if(row.event_id==null)return result;
 if(row.event_tenant_id!==tenantId||row.event_device_id!==row.device_id)throw Error('SOFTWARE_INVENTORY_OWNER_MISMATCH');
 const received=receiptDate(row.received_at);
 const invalid={...result,evidence_status:'INVALID_REPORT',received_at:received};
 if(!received||![true,1,'1'].includes(row.sanitized))return invalid;
 let payload=row.payload;
 try{if(typeof payload==='string'){if(Buffer.byteLength(payload,'utf8')>1024*1024)return invalid;payload=JSON.parse(payload)}}catch{return invalid}
 if(!object(payload)||!Array.isArray(payload.apps)||!Number.isSafeInteger(payload.count)||payload.count!==payload.apps.length||payload.count<0||payload.count>MAX_SOFTWARE_APPS)return invalid;
 const apps=[];
 for(const app of payload.apps){
  if(!object(app))return invalid;
  const name=field(app.DisplayName,512);
  if(!name)return invalid;
  const version=field(app.DisplayVersion,256),publisher=field(app.Publisher,512);
  apps.push({DisplayName:name,DisplayVersion:version,Publisher:publisher});
 }
 return {...result,evidence_status:'AGENT_REPORTED',received_at:received,reported_count:apps.length,apps};
}
export function buildInventoryResponse(rows,tenantId,{q='',limit=50,offset=0}={}){
 if(!Array.isArray(rows)||rows.length>limit+1)throw Error('SOFTWARE_INVENTORY_UNCONFIRMED');
 const seen=new Set();
 const normalized=rows.map(row=>{const item=normalizeSoftwareInventory(row,tenantId);if(seen.has(item.device_id))throw Error('SOFTWARE_INVENTORY_UNCONFIRMED');seen.add(item.device_id);return item});
 const page=normalized.slice(0,limit);
 const results=page.map(item=>({...item,apps:q?item.apps.filter(app=>[app.DisplayName,app.Publisher,app.DisplayVersion].some(v=>v?.toLowerCase().includes(q))):item.apps}));
 if(results.reduce((n,x)=>n+x.apps.length,0)>MAX_RESPONSE_APPS)throw Error('SOFTWARE_INVENTORY_PAGE_LIMIT');
 return {results,agents:page.length,reporting_agents:page.filter(x=>x.evidence_status==='AGENT_REPORTED').length,matched_apps:results.reduce((n,x)=>n+x.apps.length,0),limit,offset,next_offset:normalized.length>limit?offset+limit:null,source:'historical_agent_report',complete_fleet:offset===0&&normalized.length<=limit};
}
export function inventoryCsv(rows,tenantId,csvRow){
 if(!Array.isArray(rows)||rows.length>MAX_EXPORT_DEVICES)throw Error('SOFTWARE_EXPORT_LIMIT');
 const seen=new Set();
 const results=rows.map(row=>{const item=normalizeSoftwareInventory(row,tenantId);if(seen.has(item.device_id))throw Error('SOFTWARE_INVENTORY_UNCONFIRMED');seen.add(item.device_id);return item});
 let csv='Hostname,Application,Version,Publisher,EvidenceStatus,ReceivedAt\n', bytes=Buffer.byteLength(csv);
 const append=values=>{const line=csvRow(values);bytes+=Buffer.byteLength(line);if(bytes>MAX_EXPORT_BYTES)throw Error('SOFTWARE_EXPORT_LIMIT');csv+=line};
 for(const item of results){
  if(!item.apps.length)append([item.hostname,null,null,null,item.evidence_status,item.received_at]);
  else for(const app of item.apps)append([item.hostname,app.DisplayName,app.DisplayVersion,app.Publisher,item.evidence_status,item.received_at]);
 }
 return csv;
}
export function registerSoftwareInventoryRoutes(app,db,csvRow){
 app.get(['/api/v1/software/search','/api/software/search'],async(req,res)=>{
  const tenantId=req.user?.tenant_id;
  if(!tenantId)return res.status(403).json({error:'TENANT_REQUIRED'});
  let query;try{query=parseInventoryQuery(req.query)}catch{return res.status(400).json({error:'INVALID_INVENTORY_QUERY'})}
  try{const rows=await db.getSoftwareInventoryRows(tenantId,query.limit+1,query.offset);return res.set('Cache-Control','no-store').json(buildInventoryResponse(rows,tenantId,query))}
  catch(error){if(error.message==='SOFTWARE_INVENTORY_PAGE_LIMIT')return res.status(413).json({error:error.message,detail:'Reduce inventory page size.'});return res.status(503).json({error:'SOFTWARE_INVENTORY_UNAVAILABLE'})}
 });
 app.get(['/api/v1/software/export','/api/software/export'],async(req,res)=>{
  const tenantId=req.user?.tenant_id;
  if(!tenantId)return res.status(403).json({error:'TENANT_REQUIRED'});
  try{
   const rows=await db.getSoftwareInventoryRows(tenantId,MAX_EXPORT_DEVICES+1,0);
   if(rows.length>MAX_EXPORT_DEVICES)return res.status(413).json({error:'SOFTWARE_EXPORT_LIMIT',detail:'Use paginated inventory; this export supports at most 500 devices.'});
   const csv=inventoryCsv(rows,tenantId,csvRow);
   return res.set('Cache-Control','no-store').set('Content-Type','text/csv').set('Content-Disposition','attachment; filename="software_inventory.csv"').send(csv);
  }catch(error){if(error.message==='SOFTWARE_EXPORT_LIMIT')return res.status(413).json({error:error.message,detail:'Inventory exceeds export size limit.'});return res.status(503).json({error:'SOFTWARE_INVENTORY_UNAVAILABLE'})}
 });
}
