import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const source=fs.readFileSync(new URL('../Enterprise/portal/operations-center.js',import.meta.url),'utf8');
function harness({user={id:1,tenant_id:'office-a',role:'SUPER_ADMIN'},fetcher}={}){
 const elements=new Map(),intervals=[],listeners={};
 const element=()=>({innerHTML:'',textContent:'',value:'',isConnected:true,dataset:{},setAttribute(){},remove(){},close(){},append(){},replaceChildren(){},classList:{contains:()=>false}});
 const get=id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id)};
 get('noc-device-state').value='all';get('software-review-state').value='all';
 get('header').nextElementSibling={firstChild:null,insertBefore(e){elements.set(e.id,e)}};
 const overview={summary:{registered:2,reporting:1,unavailable:1,degraded:0,active_alerts:0,critical_alerts:0,open_incidents:0},devices:[{id:'one',hostname:'<img src=x onerror=alert(1)>',credential_active:true,telemetry_status:'AGENT_REPORTED',cpu_usage:'0%',memory_usage:null,disk_free:null}],priority_plan:[],incidents:[],alerts:[]};
 const requests=[];const ctx={window:{user},localStorage:{getItem:()=>null},document:{body:{classList:{contains:()=>false}},hidden:false,getElementById:get,querySelectorAll:()=>[],querySelector:()=>null,createElement:element,addEventListener:(type,f)=>listeners[type]=f},URLSearchParams,Date,Promise,Error,Number,String,Boolean,JSON,Math,encodeURIComponent,view:'dashboard',statCardsEl(){},setInterval:f=>intervals.push(f),setTimeout(){},fetch:async(url,opts)=>{requests.push({url,opts});const result=fetcher?await fetcher(url,opts):{status:200,body:overview};return {ok:result.status===200,json:async()=>result.body}}};vm.createContext(ctx);vm.runInContext(fs.readFileSync(new URL('../Enterprise/portal/software-policy-ui.js',import.meta.url),'utf8'),ctx);vm.runInContext(source,ctx);return {ctx,get,requests,intervals,overview};
}
test('Cookie-authenticated NOC renders and escapes endpoint names without requiring a stored bearer token',async()=>{const h=harness();await h.ctx.window.Ops.render('dashboard');assert.match(h.get('app').innerHTML,/Devices reporting/);assert.match(h.get('noc-devices').innerHTML,/&lt;img/);assert(!h.get('noc-devices').innerHTML.includes('<img'));assert.match(h.get('noc-devices').innerHTML,/0%/);assert(!('Authorization' in h.requests[0].opts.headers));assert.match(h.get('noc-ribbon').innerHTML,/1\/2 reporting/)});
test('Cookie sessions keep the ribbon when changing operations pages',async()=>{const h=harness();await h.ctx.window.Ops.render('dashboard');h.ctx.window.Ops.invalidate();h.intervals[0]();await new Promise(r=>setImmediate(r));assert.match(h.get('noc-ribbon').innerHTML,/1\/2 reporting/);assert.equal(h.requests.length,2)});
test('A workspace switch discards an in-flight response',async()=>{let release;const pending=new Promise(r=>release=r);const h=harness({fetcher:async()=>pending});const loading=h.ctx.window.Ops.render('dashboard');h.ctx.window.user={id:2,tenant_id:'office-b',role:'MONITORING'};h.get('app').innerHTML='New workspace';release({status:200,body:h.overview});await loading;assert.equal(h.get('app').innerHTML,'New workspace')});
test('Automation screen excludes seeded execution counters and unavailable trigger buttons',async()=>{const h=harness({fetcher:async()=>({status:200,body:{executor_status:'NOT_IMPLEMENTED',repair_verification:'NOT_IMPLEMENTED',policies:[{name:'Clean temp',action_type:'clean_temp',enabled:true,executions_count:999}],logs:[]}})});await h.ctx.window.Ops.render('repairs');assert.match(h.get('app').innerHTML,/NOT_IMPLEMENTED/);assert(!h.get('app').innerHTML.includes('999'));assert(!h.get('app').innerHTML.includes('Trigger'));assert.match(h.get('app').innerHTML,/Enabled preference/)});

test('Infrastructure distinguishes inactive registrations from credentialed agent evidence',async()=>{
 const h=harness({fetcher:async url=>({status:200,body:url.endsWith('/resources')?{items:[],kinds:['server']}:url.endsWith('/capabilities')?{}:h.overview})});
 h.overview.devices=[{id:'active',hostname:'Active',credential_active:true,telemetry_status:'AGENT_REPORTED'}, {id:'revoked',hostname:'Revoked',credential_active:false,telemetry_status:'AGENT_REPORTED'}];
 await h.ctx.window.Ops.render('resources');assert.match(h.get('app').innerHTML,/2 resource\(s\)/);assert.match(h.get('app').innerHTML,/inactive credentials are included/);assert(!h.get('app').innerHTML.includes('Enrolled-agent records'));
 await h.ctx.window.Ops.render('topology');const html=h.get('app').innerHTML;
 assert.match(html,/Active[\s\S]*ENROLLED_AGENT[\s\S]*Fresh/);
 assert.match(html,/Revoked[\s\S]*CREDENTIAL_INACTIVE[\s\S]*Stale \/ unverified/);
 assert(!html.slice(html.indexOf('Revoked')).includes('· Fresh'));
});

test('Capacity scope names all registered devices while withholding inactive forecasts',async()=>{
 const h=harness({fetcher:async url=>({status:200,body:url.includes('/capacity?')?{items:[]}:h.overview})});
 await h.ctx.window.Ops.render('analytics');assert.match(h.get('app').innerHTML,/All registered devices/);assert(!h.get('app').innerHTML.includes('All enrolled hosts'));
});
test('Monitoring view does not expose incident write controls',async()=>{const h=harness({user:{id:3,tenant_id:'office-a',role:'MONITORING'},fetcher:async()=>({status:200,body:{items:[],metrics:{total:0,open:0,resolved:0,mean_time_to_ack_minutes:null,mean_time_to_resolution_minutes:null,incident_minutes:0,volume:[]}}})});await h.ctx.window.Ops.render('incidents');assert(!h.get('app').innerHTML.includes('Create incident'));assert(!h.get('app').innerHTML.includes('Import active alerts'));assert.match(h.get('app').innerHTML,/Export CSV/)});

for(const role of ['MONITORING','OPERATOR'])test('Software policy exposes evidence and role-appropriate controls for '+role,async()=>{
 const h=harness({user:{id:3,tenant_id:'office-a',role},fetcher:async url=>({status:200,body:url.includes('/evaluation?')?{summary:{evaluated:1,review_required:1,not_evaluated:0},max_report_age_hours:24,next_offset:null,complete_fleet:true,devices:[{hostname:'<img src=x>',policy_status:'REVIEW_REQUIRED',evidence_status:'AGENT_REPORTED',received_at:'2026-11-29T00:00:00Z',missing_required:[],apps:[{DisplayName:'<script>bad</script>',Publisher:'Vendor',DisplayVersion:'1',policy_status:'NOT_ALLOWLISTED'}]}]}:{revision:1,rules:[{name:'Editor',publisher:'Vendor',version:null,decision:'allow',required:false,enabled:true}],history:[]}})});
 await h.ctx.window.Ops.render('packages');assert.match(h.get('app').innerHTML,/Detection only/);assert.match(h.get('software-review-results').innerHTML,/&lt;script&gt;/);assert(!h.get('software-review-results').innerHTML.includes('<img'));assert.equal(h.get('app').innerHTML.includes('Add rule'),role==='OPERATOR');assert.equal(h.get('software-review-results').innerHTML.includes('Create rule'),role==='OPERATOR');assert(!h.get('app').innerHTML.includes('Install now'));
});
