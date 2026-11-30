import {test} from 'vitest';
import assert from 'node:assert/strict';
import {normalizeSoftwareInventory as normalize,parseInventoryQuery as parse,buildInventoryResponse as build,inventoryCsv,registerSoftwareInventoryRoutes,SOFTWARE_INVENTORY_SQL} from '../../software-inventory.js';
const tenant='tenant-A', time='2026-11-25T12:00:00.000Z';
const row={device_id:'d1',tenant_id:tenant,hostname:'PC-1',agent_token_revoked:0,event_id:1,event_tenant_id:tenant,event_device_id:'d1',sanitized:1,received_at:time,payload:{count:2,apps:[{DisplayName:'Chrome',DisplayVersion:'123',Publisher:'Google',Path:'private'},{DisplayName:'Unknown'}]}};
const expected=[{DisplayName:'Chrome',DisplayVersion:'123',Publisher:'Google'},{DisplayName:'Unknown',DisplayVersion:null,Publisher:null}];
test('actual installed inventory only, strips extra fields',()=>assert.deepEqual(normalize(row,tenant).apps,expected));
test('JSON storage representation',()=>assert.deepEqual(normalize({...row,payload:JSON.stringify(row.payload)},tenant).apps,expected));
test('zero applications is a report, not missing evidence',()=>assert.equal(normalize({...row,payload:{count:0,apps:[]}},tenant).evidence_status,'AGENT_REPORTED'));
test('missing report',()=>assert.equal(normalize({...row,event_id:null},tenant).evidence_status,'NOT_REPORTED'));
for(const v of [1,true,'1',null,undefined,2])test('deny revoked or ambiguous '+String(v),()=>assert.equal(normalize({...row,agent_token_revoked:v},tenant).evidence_status,'CREDENTIAL_NOT_ACTIVE'));
for(const [k,v] of [['tenant_id','other'],['event_tenant_id','other'],['event_device_id','foreign'],['device_id',''],['hostname','']])test('reject foreign/missing identity '+k,()=>assert.throws(()=>normalize({...row,[k]:v},tenant),/OWNER_MISMATCH/));
for(const [k,v] of [['sanitized',0],['sanitized','true'],['received_at','invalid'],['received_at',null],['payload','{broken'],['payload',{count:2,apps:[]}],['payload',{count:1,apps:[{}]}],['payload',{count:1,apps:[null]}],['payload',{count:1001,apps:Array(1001).fill({DisplayName:'x'})}],['payload',{count:1,apps:[{DisplayName:'x'.repeat(513)}]}],['payload',{count:'2',apps:row.payload.apps}]])test('reject malformed evidence '+k+' '+String(v).slice(0,15),()=>assert.equal(normalize({...row,[k]:v},tenant).evidence_status,'INVALID_REPORT'));
for(const q of ['chrome','google','123'])test('filter '+q,()=>assert.equal(build([row],tenant,{q}).matched_apps,1));
test('no matches does not erase report count',()=>{const r=build([row],tenant,{q:'absent'});assert.equal(r.matched_apps,0);assert.equal(r.results[0].reported_count,2);assert.equal(r.reporting_agents,1)});
test('page lookahead and scope',()=>{const r=build([row,{...row,device_id:'d2',event_device_id:'d2'}],tenant,{limit:1,offset:20});assert.equal(r.next_offset,21);assert.equal(r.agents,1);assert.equal(r.complete_fleet,false)});
test('duplicate rows rejected',()=>assert.throws(()=>build([row,row],tenant),/UNCONFIRMED/));
for(const q of [{q:['a']},{q:'x'.repeat(257)},{limit:'0'},{limit:'201'},{limit:'1.5'},{offset:'-1'},{offset:'1000001'},{offset:['0']},{limit:20}])test('bad query '+JSON.stringify(q),()=>assert.throws(()=>parse(q),/INVALID/));
test('query defaults and normalization',()=>assert.deepEqual(parse({q:' GooGle ',limit:'20',offset:'40'}),{q:'google',limit:20,offset:40}));
test('query has exact ownership and deterministic latest row',()=>{assert.match(SOFTWARE_INVENTORY_SQL,/x\.tenant_id=d\.tenant_id AND x\.device_id=d\.id AND x\.kind='software'/);assert.match(SOFTWARE_INVENTORY_SQL,/ORDER BY x\.captured_at DESC,x\.id DESC LIMIT 1/);assert.match(SOFTWARE_INVENTORY_SQL,/WHERE d\.tenant_id=\? ORDER BY d\.id LIMIT \? OFFSET \?/)});
const csvRow=values=>values.map(v=>'"'+String(v??'').replaceAll('"','""')+'"').join(',')+'\n';
test('CSV reports actual metadata and missing evidence',()=>{const csv=inventoryCsv([row,{...row,device_id:'d2',event_id:null}],tenant,csvRow);assert.match(csv,/"Chrome","123","Google","AGENT_REPORTED"/);assert.match(csv,/"Unknown","","","AGENT_REPORTED"/);assert.match(csv,/NOT_REPORTED/);assert.doesNotMatch(csv,/Local System|1\.0\.0/)});
function fixture(rows=[row],fail=false){const routes=new Map(),calls=[];registerSoftwareInventoryRoutes({get:(paths,fn)=>paths.forEach(p=>routes.set(p,fn))},{getSoftwareInventoryRows:async(...args)=>{calls.push(args);if(fail)throw Error('private');return rows}},csvRow);return {routes,calls}}
async function request(path,{user={tenant_id:tenant},query={},rows=[row],fail=false}={}){const f=fixture(rows,fail),res={code:200,headers:{},status(n){this.code=n;return this},set(k,v){this.headers[k]=v;return this},json(v){this.body=v;return this},send(v){this.body=v;return this}};await f.routes.get(path)({user,query},res);return {...res,calls:f.calls}}
for(const p of ['/api/v1/software/search','/api/software/search','/api/v1/software/export','/api/software/export']){
 test('tenant required '+p,async()=>{const r=await request(p,{user:{}});assert.equal(r.code,403);assert.equal(r.calls.length,0)});
 test('DB outage '+p,async()=>{const r=await request(p,{fail:true});assert.equal(r.code,503);assert.equal(r.body.error,'SOFTWARE_INVENTORY_UNAVAILABLE')});
 test('success '+p,async()=>{const r=await request(p);assert.equal(r.code,200);assert.equal(r.headers['Cache-Control'],'no-store');assert.equal(r.calls[0][0],tenant)});
 test('cross tenant report refused '+p,async()=>assert.equal((await request(p,{rows:[{...row,event_tenant_id:'foreign'}]})).code,503));
}
test('invalid query before DB',async()=>{const r=await request('/api/software/search',{query:{q:['x']}});assert.equal(r.code,400);assert.equal(r.calls.length,0)});
test('pagination passed to DB',async()=>{const r=await request('/api/software/search',{query:{limit:'20',offset:'40'}});assert.deepEqual(r.calls,[[tenant,21,40]])});
test('bounded CSV export rejects oversize instead of truncation',async()=>assert.equal((await request('/api/software/export',{rows:Array(501).fill(row)})).code,413));
