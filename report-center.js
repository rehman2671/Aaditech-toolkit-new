// On-demand reports over existing tenant-owned evidence stores. No scheduler,
// delivery destination, privilege grant, automatic action or stored export.
import {crc32} from 'node:zlib';
import {createAssetStore} from './asset-registry.js';
import {createAlertOperations} from './alert-operations.js';
import {createHealthStore} from './health-policy.js';
import {buildFleetPage} from './fleet-evidence.js';
import {buildInventoryResponse} from './software-inventory.js';
import {buildLicensePage} from './license-evidence.js';
const fail=code=>{throw Error(code)};
const plain=v=>v!==null&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype;
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const device=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(v);
const text=(v,max)=>typeof v==='string'&&v.length<=max&&v===v.trim()&&!/[\x00-\x1f\x7f]/.test(v);
const fleetKinds={hardware:'hardware',disk:'diskhealth',battery:'hardware',patch:'updatecompliance',system:'health',checkin:null};
const definitions={
 assets:['Asset inventory',['Device','Hostname','Asset tag','Site','Department','Tags','Group','Desired policy','Revision','Last check-in']],
 alerts:['Alert operations',['Alert','Device','Hostname','Rule','Severity','Status','Created','Resolved']],
 health:['Advisory health score',['Device','Hostname','Score','Status','Policy revision','Missing dimensions','CPU','Memory','Disk','Battery','Network','Security']],
 hardware:['Hardware observations',['Device','Hostname','Evidence','Received','Manufacturer','Model','CPU','Cores','RAM GB','GPU','OS']],
 disk:['Disk observations',['Device','Hostname','Evidence','Received','Volume','Total GB','Free GB','Free %','SMART observation']],
 battery:['Battery observations',['Device','Hostname','Evidence','Received','Charge %','Design mWh','Full mWh','Wear %']],
 patch:['Windows update observations',['Device','Hostname','Evidence','Received','Installed KBs','Installed coverage','Pending KBs','Pending count','Catalog status']],
 system:['System health observations',['Device','Hostname','Evidence','Received','Uptime hours','CPU %','Memory %','Temperature C','Reboot observation','Stopped automatic services']],
 checkin:['Device check-in observations',['Device','Hostname','Last check-in','Recent check-in']],
 software:['Installed software summary',['Device','Hostname','Evidence','Received','Reported application count','Matched application count']],
 software_detail:['Installed software details',['Device','Hostname','Evidence','Received','Application','Version','Publisher']],
 activation:['Activation observations (admin only)',['Device','Hostname','Evidence','Received','Windows status','Office status','Windows product count','Office product count']],
 history:['Historical telemetry buckets',['Device','Range','Age start seconds','Age end seconds','Rows','CPU avg','CPU samples','Memory avg','Memory samples','Disk free avg GB','Disk samples','Latency avg ms','Latency samples']]
};
export const REPORT_KINDS=Object.freeze(Object.keys(definitions));
export const FORMATS=Object.freeze(['json','csv','xlsx','pdf']);
export function reportScope(p,kind,format='json'){
 if(!uuid(p?.tenant_id)||!['SUPER_ADMIN','OPERATOR','MONITORING'].includes(p.role)||kind==='activation'&&p.role!=='SUPER_ADMIN'||format!=='json'&&p.role==='MONITORING')fail('REPORT_SCOPE_DENIED');return p.tenant_id;
}
export function reportQuery(q){
 if(!plain(q)||!REPORT_KINDS.includes(q.kind))fail('REPORT_INVALID');const {kind,format='json'}=q;
 if(!FORMATS.includes(format))fail('REPORT_INVALID');
 const allowed=kind==='history'?['device_id','range']:kind==='assets'?['limit','after','q','site','department','group_id','tag']:kind==='alerts'?['limit','before','q','severity','status','device_id']:['software','software_detail'].includes(kind)?['limit','offset','q']:['limit','offset'];
 if(Object.keys(q).some(k=>!['kind','format',...allowed].includes(k)))fail('REPORT_INVALID');
 const filters=Object.fromEntries(allowed.filter(k=>Object.hasOwn(q,k)).map(k=>[k,q[k]]));
 if(Object.values(filters).some(v=>typeof v!=='string'))fail('REPORT_INVALID');
 if(kind==='history'){if(!device(filters.device_id)||!['1h','24h','7d','30d'].includes(filters.range))fail('REPORT_INVALID');}
 else {filters.limit??='25';if(!/^(?:[1-9]|[1-4][0-9]|50)$/.test(filters.limit))fail('REPORT_INVALID');if(allowed.includes('offset')){filters.offset??='0';if(!/^(?:0|[1-9][0-9]{0,5}|1000000)$/.test(filters.offset))fail('REPORT_INVALID')};}
 if(['software','software_detail'].includes(kind)&&filters.q!==undefined&&!text(filters.q,128))fail('REPORT_INVALID');
 return {kind,format,filters};
}
function fleetRows(kind,items){return items.flatMap(i=>{const base=[i.device_id,i.hostname];if(kind==='checkin')return [[...base,i.last_seen_at,i.recent_checkin?'YES':'NOT_CONFIRMED']];const o=i.observations[fleetKinds[kind]],d=o.data??{},a=[...base,o.status,o.received_at];switch(kind){
 case 'hardware':return [[...a,d.manufacturer,d.model,d.cpu,d.cores,d.ram_total_gb,d.gpu,d.os]];
 case 'battery':return [[...a,d.battery?.charge_percent,d.battery?.designed_mwh,d.battery?.current_mwh,d.battery?.wear_percent]];
 case 'disk':return (d.volumes?.length?d.volumes:[{}]).map(v=>[...a,v.drive,v.size_gb,v.free_gb,v.free_percent,d.smart_observation]);
 case 'patch':return [[...a,d.installed_kbs?.join('; '),d.installed_state,d.pending_kbs?.join('; '),d.pending_count,d.pending_state]];
 case 'system':return [[...a,d.uptime_hours,d.cpu_percent,d.memory_percent,d.temperature_celsius,d.reboot_observation,d.stopped_automatic_services]];
 default:fail('REPORT_INVALID');}})}
const maxBytes=2*1024*1024;
function normalizedCell(v){if(v==null)return null;if(typeof v==='number'&&Number.isFinite(v))return v;if(typeof v==='string'&&v.length<=8192)return v;fail('REPORT_DATA_LIMIT');}
function envelope(kind,filters,rows,next,now){const [title,columns]=definitions[kind];if(!Array.isArray(rows)||rows.length>1600||rows.some(r=>!Array.isArray(r)||r.length!==columns.length))fail('REPORT_DATA_LIMIT');const report={kind,title,generated_at:new Date(now).toISOString(),scope:'CURRENT_WORKSPACE',coverage:'REQUESTED_PAGE_NOT_FLEET_ATTESTATION',filters,next_cursor:next??null,columns,rows:rows.map(r=>r.map(normalizedCell)),compliance_verified:false,scheduled_delivery:false};if(Buffer.byteLength(JSON.stringify(report))>maxBytes)fail('REPORT_DATA_LIMIT');return report;}
export function createReportStore(db){const assets=createAssetStore(db),alerts=createAlertOperations(db),health=createHealthStore(db);return {async generate(p,query,now=Date.now()){
 const {kind,format,filters:f}=reportQuery(query),t=reportScope(p,kind,format);let page,rows,next;
 const pool=db.getPool(),current=()=>db.isMysqlConnected()&&db.getPool()===pool;if(!pool?.query||!current())fail('REPORT_UNAVAILABLE');
 if(kind==='assets'){page=await assets.list(p,f);rows=page.items.map(i=>[i.device_id,i.hostname,i.profile.asset_tag,i.profile.site,i.profile.department,i.profile.tags.join('; '),i.group?.name,i.desired_policy?.name,i.revision,i.last_seen_at]);next=page.next_after===null?null:{after:page.next_after};}
 else if(kind==='alerts'){page=await alerts.list(p,f);rows=page.items.map(i=>[i.id,i.device_id,i.hostname,i.rule,i.severity,i.status,i.created_at,i.resolved_at]);next=page.next_before===null?null:{before:page.next_before};}
 else if(kind==='health'){page=await health.scores(p,f);rows=page.items.map(i=>[i.device_id,i.hostname,i.score,i.status,page.policy_revision,i.missing_components.join('; '),...['cpu','memory','disk','battery','network','security'].map(k=>i.components[k].score)]);next=page.next_offset===null?null:{offset:String(page.next_offset)};}
 else if(kind==='history'){page=await health.history(p,f.device_id,{range:f.range});rows=page.buckets.map(i=>[page.device_id,page.range,i.age_start_seconds,i.age_end_seconds,i.row_count,...['cpu','memory','disk','network'].flatMap(k=>[i.metrics[k].average,i.metrics[k].sample_count])]);next=null;}
 else {const limit=+f.limit,offset=+f.offset;if(['software','software_detail'].includes(kind)){page=buildInventoryResponse(await db.getSoftwareInventoryRows(t,limit+1,offset),t,{limit,offset,q:(f.q??'').toLowerCase()});rows=kind==='software'?page.results.map(i=>[i.device_id,i.hostname,i.evidence_status,i.received_at,i.reported_count,i.reported_count===null?null:i.apps.length]):page.results.flatMap(i=>i.apps.length?i.apps.map(a=>[i.device_id,i.hostname,i.evidence_status,i.received_at,a.DisplayName,a.DisplayVersion,a.Publisher]):[[i.device_id,i.hostname,i.evidence_status,i.received_at,null,null,null]]);}
 else if(kind==='activation'){page=buildLicensePage(await db.getLicenseEvidenceRows(t,limit+1,offset),t,{limit,offset});rows=page.compliance.map(i=>[i.device_id,i.hostname,i.evidence_status,i.received_at,i.windows_status,i.office_status,i.windows.product_count,i.office.product_count]);}
 else {page=buildFleetPage(await db.getFleetEvidenceRows(t,limit+1,offset),t,{limit,offset});rows=fleetRows(kind,page.items);}next=page.next_offset===null?null:{offset:String(page.next_offset)};}
 if(!current())fail('REPORT_UNAVAILABLE');return envelope(kind,f,rows,next,now);
 }};}
const metadata=r=>[['Report',r.title],['Generated UTC',r.generated_at],['Scope',r.scope],['Coverage',r.coverage],['Filters',JSON.stringify(r.filters)],['Next cursor',r.next_cursor?JSON.stringify(r.next_cursor):'None'],['Compliance verified','No'],['Scheduled delivery','No']];
export function reportCSV(r,csvRow){return [...metadata(r),[],r.columns,...r.rows].map(row=>csvRow(row)).join('');}
// ECMA-376 inline strings: untrusted values never become formulas, external
// relationships or numeric inference. Encode XML-invalid characters visibly.
function safeUnicode(s){return Array.from(String(s),c=>{const n=c.codePointAt(0);return n===9||n===10||n===13||n>=32&&n<=0xd7ff||n>=0xe000&&n<=0xfffd||n>=0x10000&&n<=0x10ffff?c:'[U+'+n.toString(16).toUpperCase()+']'}).join('');}
const xml=s=>safeUnicode(s).replace(/_x[0-9a-fA-F]{4}_/g,m=>'_x005F_'+m.slice(1)).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
function worksheet(rows){return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'+rows.map((row,i)=>'<row r="'+(i+1)+'">'+row.map((v,j)=>{const ref=String.fromCharCode(65+j)+(i+1);return v===null?'<c r="'+ref+'"/>':typeof v==='number'?'<c r="'+ref+'" t="n"><v>'+v+'</v></c>':'<c r="'+ref+'" t="inlineStr"><is><t xml:space="preserve">'+xml(v)+'</t></is></c>'}).join('')+'</row>').join('')+'</sheetData></worksheet>';}
// Small deterministic ZIP32, stored entries only; fixed part names and size
// caps. No network, temporary server files or additional npm dependency.
function zipStored(parts){let offset=0;const local=[],central=[];for(const [name,content] of Object.entries(parts)){const n=Buffer.from(name),b=Buffer.from(content),crc=crc32(b);const h=Buffer.alloc(30);h.writeUInt32LE(0x04034b50);h.writeUInt16LE(20,4);h.writeUInt16LE(33,12);h.writeUInt32LE(crc,14);h.writeUInt32LE(b.length,18);h.writeUInt32LE(b.length,22);h.writeUInt16LE(n.length,26);local.push(h,n,b);const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(33,14);c.writeUInt32LE(crc,16);c.writeUInt32LE(b.length,20);c.writeUInt32LE(b.length,24);c.writeUInt16LE(n.length,28);c.writeUInt32LE(offset,42);central.push(c,n);offset+=h.length+n.length+b.length;}const index=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(Object.keys(parts).length,8);end.writeUInt16LE(Object.keys(parts).length,10);end.writeUInt32LE(index.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...local,index,end]);}
export function reportXLSX(r){const p={
 '[Content_Types].xml':'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
 '_rels/.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
 'xl/workbook.xml':'<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Scope" sheetId="1" r:id="rId1"/><sheet name="Data" sheetId="2" r:id="rId2"/></sheets></workbook>',
 'xl/_rels/workbook.xml.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
 'xl/worksheets/sheet1.xml':worksheet(metadata(r)), 'xl/worksheets/sheet2.xml':worksheet([r.columns,...r.rows])};const output=zipStored(p);if(output.length>16*1024*1024)fail('REPORT_DATA_LIMIT');return output;}
// Portable text-only PDF, fixed ASCII font, visible codepoint escapes for
// unsupported Unicode. Page/row boundaries and long fields never silently cut.
const printable=s=>Array.from(String(s??'Unknown'),c=>{const n=c.codePointAt(0);return n>=32&&n<=126?c:'[U+'+n.toString(16).toUpperCase()+']'}).join('');
const pdfLiteral=s=>s.replace(/[\\()]/g,'\\$&');
export function reportPDF(r){const lines=[];const add=s=>{const x=printable(s);for(let i=0;i<Math.max(1,x.length);i+=88)lines.push(x.slice(i,i+88))};metadata(r).forEach(([k,v])=>add(k+': '+v));add('');if(!r.rows.length)add('No rows in requested page.');r.rows.forEach((row,i)=>{add('Record '+(i+1));row.forEach((v,j)=>add(r.columns[j]+': '+(v??'Unknown')));add('')});const count=Math.max(1,Math.ceil(lines.length/47));if(count>100)fail('REPORT_DATA_LIMIT');const objects=['<< /Type /Catalog /Pages 2 0 R >>','', '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>'];const kids=[];for(let i=0;i<count;i++){const page=objects.length+1,content=page+1;kids.push(page+' 0 R');objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents '+content+' 0 R >>');const stream='BT /F1 10 Tf 36 752 Td 14 TL ('+pdfLiteral('AadiTech | '+r.kind+' | Page '+(i+1)+' / '+count)+') Tj T* T* '+lines.slice(i*47,(i+1)*47).map(x=>'('+pdfLiteral(x)+') Tj T*').join('\n')+' ET\n';objects.push('<< /Length '+Buffer.byteLength(stream)+' >>\nstream\n'+stream+'endstream');}objects[1]='<< /Type /Pages /Kids ['+kids.join(' ')+'] /Count '+count+' >>';let body='%PDF-1.4\n',offsets=[0];objects.forEach((o,i)=>{offsets.push(Buffer.byteLength(body));body+=(i+1)+' 0 obj\n'+o+'\nendobj\n'});const at=Buffer.byteLength(body);body+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+at+'\n%%EOF\n';return Buffer.from(body);}
export function registerReportCenterRoutes(app,db,csvRow,logAudit){const store=createReportStore(db);app.get('/api/v1/report-center',async(req,res)=>{res.set('Cache-Control','no-store');try{const q=reportQuery(req.query),r=await store.generate(req.user,req.query);if(q.format==='json')return res.json(r);const output=q.format==='csv'?reportCSV(r,csvRow):q.format==='xlsx'?reportXLSX(r):reportPDF(r);logAudit(req.user,'REPORT_PAGE_EXPORTED','Report:'+q.kind,{format:q.format,row_count:r.rows.length,coverage:r.coverage},req);return res.set('Content-Type',{csv:'text/csv; charset=utf-8',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',pdf:'application/pdf'}[q.format]).set('Content-Disposition','attachment; filename="aaditech-'+q.kind+'.'+q.format+'"').send(output);}catch(e){const code=e?.message;const status=code?.endsWith('SCOPE_DENIED')?403:code==='REPORT_INVALID'||code?.endsWith('QUERY_INVALID')||code==='ASSET_INVALID'?400:code?.endsWith('NOT_FOUND')?404:code==='REPORT_DATA_LIMIT'||code?.endsWith('PAGE_LIMIT')?413:503;return res.status(status).json({error:status===503?'REPORT_UNAVAILABLE':status===400?'REPORT_INVALID':status===413?'REPORT_DATA_LIMIT':status===404?'REPORT_NOT_FOUND':'REPORT_SCOPE_DENIED'})}});}
