import test from 'node:test';
import assert from 'node:assert/strict';
import {forecastSeries,incidentMetrics,operationsScope,validateResourceParent,assistantEvidence,requestLocalAdvisory,registerOperationsRoutes} from '../operations-center.js';
import {validateMonitor,probeHttpMonitor,startOperationsWorker} from '../operations-monitors.js';

const now=Date.parse('2026-11-29T00:00:00Z');
test('Model failure still returns scoped facts with an explicit non-AI notice',async()=>{
 const handlers={},app={get(){},post:(path,fn)=>handlers[path]=fn,patch(){}};
 const db={getDevices:async({tenant_id})=>{assert.equal(tenant_id,'00000000-0000-0000-0000-000000000001');return []},isMysqlConnected:()=>true,getPool:()=>({query:async()=>[[]]})};
 registerOperationsRoutes(app,db,{env:{OPERATIONS_LOCAL_AI_URL:'http://127.0.0.1:11434',OPERATIONS_LOCAL_AI_MODEL:'fixture'},fetcher:async()=>{throw Error('private transport detail')}});
 const response={setHeader(){},json(value){this.body=value},status(code){this.code=code;return this}};
 await handlers['/api/v1/operations/assistant']({method:'POST',user:{tenant_id:'00000000-0000-0000-0000-000000000001',role:'MONITORING'},body:{prompt:'Inspect'}},response);
 assert.equal(response.body.engine,'EVIDENCE_SUMMARY');assert.equal(response.body.local_model_status,'UNAVAILABLE');assert.equal(response.body.actions_executed,false);
 assert.match(response.body.notice,/no AI diagnosis was produced/);assert.equal(response.body.model,null);assert(!JSON.stringify(response.body).includes('private transport detail'));
});
test('Local advisory uses a bounded, nonredirecting local request and validates the response',async()=>{
 const answer=await requestLocalAdvisory(new URL('http://127.0.0.1:11434'),{model:'fixture',prompt:'Inspect',context:{reporting_count:1},fetcher:async(url,opts)=>{
  assert.equal(url.href,'http://127.0.0.1:11434/api/chat');assert.equal(opts.redirect,'error');assert(opts.signal instanceof AbortSignal);
  const body=JSON.parse(opts.body);assert.equal(body.stream,false);assert.match(body.messages[0].content,/never claim a repair/);
  return {ok:true,text:async()=>JSON.stringify({message:{content:'Measured facts require investigation.'}})};
 }});
 assert.equal(answer,'Measured facts require investigation.');
});
for(const [name,fetcher] of [
 ['timeout',async()=>{throw Error('Synthetic timeout')}],
 ['unavailable',async()=>({ok:false})],
 ['malformed',async()=>({ok:true,text:async()=>'{broken'})],
 ['empty',async()=>({ok:true,text:async()=>'{"message":{"content":""}}'})],
 ['oversized',async()=>({ok:true,text:async()=>'x'.repeat(100001)})]
])test('Local advisory rejects '+name+' instead of inventing a diagnosis',async()=>{
 await assert.rejects(requestLocalAdvisory(new URL('http://127.0.0.1'),{model:'fixture',prompt:'Inspect',context:{},fetcher}));
});
test('Assistant separates measured reporting devices from sample and stale records',()=>{
 const rows=[{id:'real',hostname:'REAL-PC',credential_active:true,telemetry_status:'AGENT_REPORTED',cpu_usage:'10%',memory_usage:'20%',disk_free:'100 GB',device_token_hash:'secret'}, {id:'sample',hostname:'SAMPLE',credential_active:false,telemetry_status:'CREDENTIAL_INACTIVE',ip_address:'fixture-address',cpu_usage:'99%'}, {id:'old',hostname:'STALE',credential_active:true,telemetry_status:'STALE'}];
 const e=assistantEvidence(rows);assert.equal(e.context.reporting_count,1);assert.equal(e.context.not_reporting_count,2);assert.deepEqual(e.context.reporting_devices.map(d=>d.hostname),['REAL-PC']);assert(!JSON.stringify(e).includes('secret'));assert(!JSON.stringify(e).includes('fixture-address'));assert(!e.facts.includes('99%'));assert.match(e.facts,/1\/3/);assert.equal(assistantEvidence(rows,'sample').context.reporting_count,0);
});
const series=(key,values)=>values.map((v,i)=>({recorded_at:new Date(now-(values.length-1-i)*15*60000),[key]:v}));
test('OLS uses every measured sample and projects a threshold crossing',()=>{
 const r=forecastSeries(series('cpu_pct',[20,30,40,50,60]),'cpu',{now});
 assert.equal(r.status,'AT_RISK');assert.equal(r.daily_drift,960);assert.equal(r.r_squared,1);assert.equal(r.days_to_breach,0.03);assert.equal(r.projection.length,17);
});
test('Free disk approaches a lower threshold; stable history has no fabricated breach',()=>{
 const falling=forecastSeries(series('disk_free_gb',[100,90,80,70,60]),'disk',{now,threshold:15});
 assert.equal(falling.status,'AT_RISK');assert.equal(falling.daily_drift,-960);
 const stable=forecastSeries(series('ram_pct',[50,50,50,50,50]),'ram',{now});
 assert.equal(stable.status,'NO_BREACH_IN_HORIZON');assert.equal(stable.days_to_breach,null);
});
test('Missing, conflicting, stale and interrupted measurements do not become forecasts',()=>{
 assert.equal(forecastSeries(series('cpu_pct',[null,null,null,null,null]),'cpu',{now}).status,'INSUFFICIENT_DATA');
 const rows=series('cpu_pct',[20,30,40,50,60]);
 assert.equal(forecastSeries([...rows,{...rows[0],cpu_pct:99}],'cpu',{now}).status,'INSUFFICIENT_DATA');
 assert.equal(forecastSeries(rows,'cpu',{now:now+16*60000}).status,'STALE_DATA');
 const gap=rows.map((r,i)=>({...r,recorded_at:new Date(now-(4-i)*2*3600000)}));
 assert.equal(forecastSeries(gap,'cpu',{now}).status,'OBSERVATION_GAP');
});
test('Already-breached measurements and a zero measurement are preserved',()=>{
 assert.equal(forecastSeries(series('cpu_pct',[80,81,83,85,90]),'cpu',{now}).status,'BREACHED');
 assert.equal(forecastSeries(series('disk_free_gb',[4,3,2,1,0]),'disk',{now,threshold:15}).current,0);
});
test('Incident durations come from recorded timestamps; endpoint repair is not inferred',()=>{
 const r=incidentMetrics([{created_at:new Date(now-60*60000),acknowledged_at:new Date(now-50*60000),resolved_at:new Date(now-30*60000),status:'resolved'},{created_at:new Date(now-20*60000),status:'open'}],now);
 assert.equal(r.mean_time_to_ack_minutes,10);assert.equal(r.mean_time_to_resolution_minutes,30);assert.equal(r.incident_minutes,50);assert.equal(r.open,1);assert.equal(r.auto_repaired,null);assert.equal(r.service_downtime_minutes,null);
});
test('Operations require an authenticated workspace and monitoring cannot mutate',()=>{
 const tenant='12345678-1234-1234-1234-123456789abc';
 assert.equal(operationsScope({tenant_id:tenant,role:'MONITORING'}),tenant);
 assert.throws(()=>operationsScope({tenant_id:tenant,role:'MONITORING'},true),/DENIED/);
 assert.throws(()=>operationsScope({tenant_id:tenant,role:'AGENT'}),/DENIED/);
 assert.throws(()=>operationsScope({tenant_id:'other',role:'SUPER_ADMIN'}),/DENIED/);
});
test('Resource links must exist in the workspace and cannot form a cycle',()=>{
 const resources=[{id:'a',parent_id:'b'},{id:'b',parent_id:null}];
 assert.throws(()=>validateResourceParent(resources,[],'b','a'),/CYCLE/);
 assert.throws(()=>validateResourceParent(resources,[],'c','other-tenant'),/PARENT_NOT/);
 assert.doesNotThrow(()=>validateResourceParent(resources,[{id:'host'}],'c','host'));
});
test('HTTP targets cannot escape the server allowlist or carry credentials',()=>{
 const valid={name:'Lab',target_url:'http://127.0.0.1:3000/healthz'};
 assert.equal(validateMonitor(valid,{}).interval_sec,300);
 for(const target_url of ['http://169.254.169.254/latest','file:///etc/passwd','http://admin:secret@127.0.0.1:3000/','http://127.0.0.1:3000/?secret=x','http://127.0.0.1:3001/'])assert.throws(()=>validateMonitor({...valid,target_url},{}));
 assert.throws(()=>validateMonitor({...valid,interval_sec:1},{}));
 assert.equal(validateMonitor({...valid,target_url:'https://owned.example/'},{OPERATIONS_MONITOR_TARGETS:'owned.example:443'}).target_url,'https://owned.example/');
});
test('HTTP observations measure responses without following redirects or storing content',async()=>{
 let cancelled=false;const r=await probeHttpMonitor({target_url:'http://127.0.0.1:3000/',expected_status:200},{fetcher:async(url,opts)=>{assert.equal(opts.redirect,'manual');return {status:302,body:{cancel:async()=>{cancelled=true}}}},now:(()=>{let i=0;return ()=>i++*10})()});
 assert.equal(r.status,'DOWN');assert.equal(r.http_status,302);assert.equal(r.latency_ms,10);assert.ok(cancelled);
 const error=await probeHttpMonitor({},{fetcher:async()=>{throw Error('private certificate detail')}});
 assert.equal(error.status,'ERROR');assert.equal(error.error_code,'NETWORK_OR_TLS_ERROR');assert.ok(!JSON.stringify(error).includes('private'));
});
test('Background worker drains pending work on shutdown',async()=>{
 let finish;const blocked=new Promise(resolve=>{finish=resolve});let calls=0;
 const stop=startOperationsWorker({query:async()=>{calls++;await blocked;return []},syncAlerts:async()=>{}},{run:async()=>{}},{intervalMs:1000});
 const drained=stop();finish();await drained;assert.equal(calls,3);
});
