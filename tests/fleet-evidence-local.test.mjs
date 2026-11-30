import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import vm from 'node:vm';
import fs from 'node:fs';
import {KINDS,FLEET_EVIDENCE_SQL,normalizeFleetRow,normalizeHardware,normalizeDiskHealth,normalizeHealth,normalizeUpdates,parseFleetPage,buildFleetPage,fleetCSV,registerFleetEvidenceRoutes,redactRestrictedCollectorPayload} from '../fleet-evidence.js';
const now='2026-11-26T06:00:00Z';
const row=(kind='hardware',payload={schema_version:2,cpu:'CPU',ram_total_gb:16},extra={})=>({device_id:'d1',tenant_id:'a',hostname:'PC',agent_token_revoked:0,[kind+'_id']:1,[kind+'_tenant']:'a',[kind+'_device']:'d1',[kind+'_sanitized']:1,[kind+'_received']:now,[kind+'_payload']:payload,...extra});
const validUpdate={schema_version:2,installed_kbs:['KB1234'],installed_state:'COMPLETE',pending_kbs:['KB2345'],pending_state:'QUERY_SUCCEEDED',pending_count:1,catalog_source:'WINDOWS_UPDATE_LOCAL_CATALOG'};
for(const k of KINDS){
 test(k+' owner mismatch rejected',()=>assert.throws(()=>normalizeFleetRow(row(k,{}, {[k+'_tenant']:'foreign'}),'a'),/OWNER/));
 test(k+' wrong device rejected',()=>assert.throws(()=>normalizeFleetRow(row(k,{}, {[k+'_device']:'other'}),'a'),/OWNER/));
 test(k+' unsanitized rejected',()=>assert.equal(normalizeFleetRow(row(k,{}, {[k+'_sanitized']:0}),'a').observations[k].status,'INVALID_REPORT'));
 test(k+' malformed JSON rejected',()=>assert.equal(normalizeFleetRow(row(k,'oops'),'a').observations[k].status,'INVALID_REPORT'));
 test(k+' missing date rejected',()=>assert.equal(normalizeFleetRow(row(k,{}, {[k+'_received']:null}),'a').observations[k].status,'INVALID_REPORT'));
 test(k+' collector error rejected',()=>assert.equal(normalizeFleetRow(row(k,{error:'failed'}),'a').observations[k].status,'INVALID_REPORT'));
 test(k+' revoked suppressed',()=>assert.equal(normalizeFleetRow(row(k,{}, {agent_token_revoked:1}),'a').observations[k].status,'CREDENTIAL_NOT_ACTIVE'));
}
for(const q of [{limit:0},{limit:'0'},{limit:'51'},{limit:['1']},{offset:'-1'},{offset:'1000001'},{tenant:'b'},{offset:'1.5'},{limit:'x'},{offset:{}},null])test('invalid query '+JSON.stringify(q),()=>assert.throws(()=>parseFleetPage(q),/INVALID/));
test('query defaults',()=>assert.deepEqual(parseFleetPage({}),{limit:25,offset:0}));
test('query explicit',()=>assert.deepEqual(parseFleetPage({limit:'50',offset:'10'}),{limit:50,offset:10}));
test('page with next',()=>assert.equal(buildFleetPage([row(),row('hardware',{}, {device_id:'d2',hardware_device:'d2'})],'a',{limit:1,offset:0}).next_offset,1));
test('duplicate device rejected',()=>assert.throws(()=>buildFleetPage([row(),row()],'a',{limit:2,offset:0}),/UNCONFIRMED/));
test('foreign device rejected',()=>assert.throws(()=>normalizeFleetRow(row('hardware',{}, {tenant_id:'b'}),'a'),/OWNER/));
test('no evidence is unknown',()=>assert.equal(normalizeFleetRow(row(),'a').observations.health.status,'NOT_REPORTED'));
for(const v of [null,undefined,0,-1,NaN,Infinity,'16',65537])test('invalid RAM '+String(v),()=>assert.equal(normalizeHardware({ram_total_gb:v}).ram_total_gb,null));
test('hardware measured RAM',()=>assert.equal(normalizeHardware({ram_total_gb:16}).ram_total_gb,16));
test('serials omitted',()=>assert.doesNotMatch(JSON.stringify(normalizeHardware({serial:'secret',disks:[{SerialNumber:'secret',Model:'SSD',SizeGB:100}]})),/secret/));
test('battery zero charge preserved',()=>assert.equal(normalizeHardware({battery:{charge_percent:0}}).battery.charge_percent,0));
test('battery matched capacity wear',()=>assert.equal(normalizeHardware({schema_version:2,battery:{designed_mwh:100,current_mwh:75}}).battery.wear_percent,25));
test('battery legacy pair not trusted',()=>assert.equal(normalizeHardware({battery:{designed_mwh:100,current_mwh:75,wear_percent:25}}).battery.wear_percent,null));
test('battery impossible pair unknown',()=>assert.equal(normalizeHardware({schema_version:2,battery:{designed_mwh:100,current_mwh:101}}).battery.wear_percent,null));
test('disk missing SMART not healthy',()=>assert.equal(normalizeDiskHealth({}).smart_observation,'NOT_VERIFIED'));
test('disk false SMART not healthy',()=>assert.equal(normalizeDiskHealth({predicted_failure:false,smart_failures:[]}).smart_observation,'NOT_VERIFIED'));
test('disk true SMART observed',()=>assert.equal(normalizeDiskHealth({predicted_failure:true}).smart_observation,'FAILURE_REPORTED'));
test('disk observed failure count',()=>assert.equal(normalizeDiskHealth({smart_failures:[{Disk:'secret'}]}).smart_failure_count,1));
test('disk free zero preserved',()=>assert.equal(normalizeDiskHealth({logical:[{SizeGB:100,FreeGB:0}]}).volumes[0].free_percent,0));
test('disk impossible free excluded',()=>assert.equal(normalizeDiskHealth({logical:[{SizeGB:100,FreeGB:101}]}).volumes[0].free_gb,null));
test('disk percentage recomputed',()=>assert.equal(normalizeDiskHealth({logical:[{SizeGB:100,FreeGB:25,FreePercent:99}]}).volumes[0].free_percent,25));
test('health zero CPU and RAM valid',()=>assert.deepEqual([normalizeHealth({cpu_percent:0}).cpu_percent,normalizeHealth({memory_percent:0}).memory_percent],[0,0]));
test('reboot false not verified',()=>assert.equal(normalizeHealth({reboot_pending:false}).reboot_observation,'NOT_VERIFIED'));
test('reboot true reported',()=>assert.equal(normalizeHealth({reboot_pending:true}).reboot_observation,'PENDING_REPORTED'));
test('update legacy not trusted',()=>assert.equal(normalizeUpdates({last_install_date:'2026-01-01'}).installed_state,'LEGACY_UNVERIFIED'));
test('update complete QFE bounded',()=>assert.equal(normalizeUpdates(validUpdate).installed_state,'QFE_QUERY_COMPLETE'));
test('update truncated QFE',()=>assert.equal(normalizeUpdates({...validUpdate,installed_state:'TRUNCATED'}).installed_state,'QFE_QUERY_TRUNCATED'));
test('local catalog never compliance',()=>assert.equal(normalizeUpdates(validUpdate).compliance_verified,false));
test('local catalog observed count',()=>assert.equal(normalizeUpdates(validUpdate).pending_count,1));
test('local zero count not verified compliance',()=>assert.equal(normalizeUpdates({...validUpdate,pending_count:0,pending_kbs:[]}).compliance_verified,false));
for(const p of [{pending_count:-1},{pending_count:'1'},{pending_count:0},{pending_kbs:['not KB']},{pending_kbs:['KB1234','kb1234']},{catalog_source:'ONLINE'},{pending_state:'FAILED'}])test('invalid pending '+JSON.stringify(p),()=>assert.equal(normalizeUpdates({...validUpdate,...p}).pending_count,null));
const csvRow=values=>values.map(x=>'"'+String(x??'').replaceAll('"','""')+'"').join(',')+'\n';
test('CSV contains four observations per device',()=>assert.equal(fleetCSV([normalizeFleetRow(row(),'a')],csvRow).trim().split('\n').length,5));
function fixture(){const db=new DatabaseSync(':memory:');db.exec(`CREATE TABLE devices(id TEXT PRIMARY KEY,tenant_id TEXT,hostname TEXT,agent_token_revoked INTEGER,last_seen_at TEXT);CREATE TABLE events(id INTEGER PRIMARY KEY,tenant_id TEXT,device_id TEXT,kind TEXT,sanitized INTEGER,payload TEXT,captured_at TEXT);INSERT INTO devices VALUES ('d1','a','PC',0,NULL),('d2','a','PC',1,NULL),('d3','b','PC',0,NULL);INSERT INTO events VALUES (1,'a','d1','hardware',1,'old','2026-01-01'),(2,'a','d1','hardware',1,'tie1','2026-01-02'),(3,'a','d1','hardware',1,'tie2','2026-01-02'),(4,'b','d1','hardware',1,'foreign','2026-01-03'),(5,'a','d2','hardware',1,'otherdevice','2026-01-03'),(6,'a','d1','updatecompliance',1,'updates','2026-01-02'),(7,'a','d1','diskhealth',1,'disk','2026-01-02'),(8,'a','d1','health',1,'health','2026-01-02'),(9,NULL,'d1','hardware',1,'unowned','2026-01-04');`);return db;}
for(const [name,args,check] of [['tenant filter',['a',10,0],r=>assert.deepEqual(r.map(x=>x.device_id),['d1','d2'])],['latest tie',['a',10,0],r=>assert.equal(r[0].hardware_payload,'tie2')],['separate same hostname',['a',10,0],r=>assert.equal(r[1].hardware_payload,'otherdevice')],['all kinds',['a',10,0],r=>assert.deepEqual([r[0].updatecompliance_payload,r[0].diskhealth_payload,r[0].health_payload],['updates','disk','health'])],['other tenant missing',['b',10,0],r=>assert.equal(r[0].hardware_id,null)],['offset',['a',1,1],r=>assert.equal(r[0].device_id,'d2')]])test('real SQLite '+name,()=>{const db=fixture();try{check(db.prepare(FLEET_EVIDENCE_SQL).all(...args))}finally{db.close()}});
function response(){return {code:200,headers:{},set(k,v){this.headers[k]=v;return this},status(n){this.code=n;return this},json(v){this.body=v;return this},send(v){this.body=v;return this}}}
for(const [name,user,query,db,code] of [['missing tenant',{}, {},{},403],['bad query',{tenant_id:'a'},{limit:'500'},{},400],['DB failure',{tenant_id:'a'},{},{getFleetEvidenceRows:async()=>{throw Error('secret')}},503],['owner mismatch',{tenant_id:'a'},{},{getFleetEvidenceRows:async()=>[row('hardware',{}, {tenant_id:'b'})]},503],['valid',{tenant_id:'a'},{},{getFleetEvidenceRows:async(t,l,o)=>{assert.deepEqual([t,l,o],['a',26,0]);return [row()]}},200]])test('API adapter '+name,async()=>{const routes={};registerFleetEvidenceRoutes({get:(path,fn)=>routes[path]=fn},db,csvRow);const r=response();await routes['/api/v1/fleet/evidence']({user,query},r);assert.equal(r.code,code);assert.equal(r.headers['Cache-Control'],'no-store');assert.doesNotMatch(JSON.stringify(r.body),/secret/)});
test('CSV API uses page scope',async()=>{const routes={};registerFleetEvidenceRoutes({get:(p,f)=>routes[p]=f},{getFleetEvidenceRows:async(t,l,o)=>{assert.deepEqual([t,l,o],['a',2,3]);return [row()]}},csvRow);const r=response();await routes['/api/v1/fleet/evidence/export']({user:{tenant_id:'a'},query:{limit:'1',offset:'3'}},r);assert.equal(r.code,200);assert.equal(r.headers['Content-Type'],'text/csv');assert.match(r.body,/Hostname,DeviceId/)});
const html=fs.readFileSync(new URL('../Enterprise/portal/index.html',import.meta.url),'utf8'); const start=html.indexOf('let fleetOffset = 0;'),end=html.indexOf('async function renderAgents() {',start); if(start<0||end<=start)throw Error('Missing fleet portal');const portal=html.slice(start,end);
test('portal rendering uses escaped evidence and no fake success',async()=>{const app={innerHTML:''};let cards;const context=vm.createContext({app,api:async()=>({items:[normalizeFleetRow(row('hardware',{schema_version:2,cpu:'<script>x</script>',ram_total_gb:16}),'a')],next_offset:null}),esc:x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;'),statCardsEl:x=>cards=x});vm.runInContext(portal,context);await vm.runInContext('renderFleet()',context);assert.match(app.innerHTML,/&lt;script&gt;/);assert.doesNotMatch(app.innerHTML,/<script>|badge on/);assert.match(app.innerHTML,/NOT_REPORTED/);assert.match(app.innerHTML,/Historical receipt/);assert.equal(cards.length,4)});

for(const [name,stamp,revoked,want] of [['recent',new Date(Date.now()-1000).toISOString(),0,true],['old',new Date(Date.now()-700000).toISOString(),0,false],['future',new Date(Date.now()+700000).toISOString(),0,false],['revoked',new Date(Date.now()-1000).toISOString(),1,false],['missing',null,0,false]])test('checkin '+name,()=>assert.equal(normalizeFleetRow(row('hardware',{}, {last_seen_at:stamp,agent_token_revoked:revoked}),'a').recent_checkin,want));

for(const k of ['licenses','LICENSES','license_info',' licenses '])test('restricted event '+k,()=>{const original={kind:k,payload:{key:'private'},id:1};assert.deepEqual(redactRestrictedCollectorPayload(original),{kind:k,payload:{evidence_status:'RESTRICTED_COLLECTOR_PAYLOAD'},id:1});assert.equal(original.payload.key,'private')});
test('other events remain compatible',()=>{const original={kind:'health',payload:{cpu:2}};assert.equal(redactRestrictedCollectorPayload(original),original)});
