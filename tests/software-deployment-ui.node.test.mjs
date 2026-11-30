import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../Enterprise/portal/software-deployment-ui.js',import.meta.url),'utf8');
function fixture(role='SUPER_ADMIN',overrides={}){
 const state={html:'',dialog:'',calls:[],elements:{},data:{packages:[],jobs:[],devices:[],...overrides}};
 const context=vm.createContext({window:{user:{role}},document:{getElementById:id=>state.elements[id]||{value:'',dataset:{},close(){}}},console});vm.runInContext(source,context);
 const E=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
 const deps={E,date:v=>v,button:(l,a,id)=>`<button data-ops="${a}" data-value="${E(id)}">${l}</button>`,kpi:(l,v)=>`<div>${l}: ${v}</div>`,header:(t,d,b)=>t+d+b,display:s=>state.html=s,field:(l,id,s)=>l+s,dialog:(t,s)=>state.dialog=t+s,writable:()=>role!=='MONITORING',request:async(path,body,method)=>{state.calls.push({path,body,method});return path.endsWith('/jobs/job')?{id:'job',hostname:'LAB',action:'install',status:'approved',revision:2,envelope_sha256:'a'.repeat(64),events:[],...state.data.job}:state.data},download:async()=>{state.download=true}};
 return {...state,state,api:context.window.SoftwareDeployment,deps};
}
test('Empty deployment screen explains manual execution and shows no fabricated packages',async()=>{const f=fixture();await f.api.render(f.deps);assert.match(f.state.html,/Automatic remote installation is not enabled/);assert.match(f.state.html,/No packages registered/);assert.match(f.state.html,/No deployment jobs requested/)});
test('Untrusted package labels are escaped',async()=>{const f=fixture('SUPER_ADMIN',{packages:[{id:'one',name:'<img src=x onerror=alert(1)>',status:'draft'}]});await f.api.render(f.deps);assert.ok(!f.state.html.includes('<img'));assert.match(f.state.html,/&lt;img/)});
test('Monitoring role can read details but cannot mutate or export',async()=>{const f=fixture('MONITORING');await f.api.render(f.deps);assert.ok(!f.state.html.includes('deployment-new-package'));await assert.rejects(f.api.action('deployment-new-package',''));await assert.rejects(f.api.action('deployment-export','job'))});
test('Package review exposes exact pins and separate admin decision',async()=>{const f=fixture('SUPER_ADMIN',{packages:[{id:'one',name:'Editor',status:'draft',revision:1,msi_sha256:'a'.repeat(64),signer_sha256:'b'.repeat(64)}]});await f.api.render(f.deps);await f.api.action('deployment-package','one');assert.match(f.state.dialog,/Approve package/);assert.match(f.state.dialog,/including any MSI custom actions/);assert.match(f.state.dialog,/Signer certificate SHA-256/)});
test('Operator cannot see package approval controls',async()=>{const f=fixture('OPERATOR',{packages:[{id:'one',name:'Editor',status:'draft'}]});await f.api.render(f.deps);await f.api.action('deployment-package','one');assert.ok(!f.state.dialog.includes('Approve package'))});
test('No eligible package or device prevents job request',async()=>{const f=fixture();await f.api.render(f.deps);await assert.rejects(f.api.action('deployment-new-job',''),/approved package and enrolled device/)});
test('Invalid package form sends no mutation',async()=>{const f=fixture();await f.api.render(f.deps);await assert.rejects(f.api.action('deployment-save-package',''),/exact MSI identity/);assert.equal(f.state.calls.length,1)});
test('Approved job shows pinned digest check-only command and local execution boundary',async()=>{const f=fixture();await f.api.render(f.deps);await f.api.action('deployment-job','job');assert.match(f.state.dialog,/a{64}/);assert.match(f.state.dialog,/Invoke-Approved-SoftwareJob.ps1/);assert.match(f.state.dialog,/local Administrator adds/);assert.ok(!f.state.dialog.includes('Run remotely'))});
test('Timeout receipt never claims no installer ran; recovery exposes observation boundary',async()=>{const f=fixture('SUPER_ADMIN',{job:{status:'indeterminate',receipt:{outcome:'INDETERMINATE',exit_code:null,post_state:'UNKNOWN'},recovery:{can_review:false,reason:'FRESH_DEVICE_POSTCHECK_REQUIRED'}}});await f.api.render(f.deps);await f.api.action('deployment-job','job');assert.ok(!f.state.dialog.includes('No installer run'));assert.match(f.state.dialog,/Not available/);assert.match(f.state.dialog,/Test-SoftwareJobPostcheck.ps1/);assert.ok(!f.state.dialog.includes('deployment-review-job'))});
test('Admin can review fresh evidence only with an explicit acknowledgement',async()=>{const f=fixture('SUPER_ADMIN',{job:{status:'running',recovery:{can_review:true,observation_id:'observation',reason:'ADMIN_REVIEW_REQUIRED_NO_AUTOMATIC_EXECUTION'}}});f.state.elements['noc-dialog']={dataset:{},close(){}};await f.api.render(f.deps);await f.api.action('deployment-job','job');assert.match(f.state.dialog,/Close review without re-execution/);assert.match(f.state.dialog,/does not certify success/);f.state.elements['deployment-note']={value:'Reviewed device'};f.state.elements['deployment-review-ack']={checked:false};await assert.rejects(f.api.action('deployment-review-job','job'),/acknowledge/);assert.equal(f.state.calls.filter(c=>c.path.endsWith('/review')).length,0);f.state.elements['deployment-review-ack'].checked=true;await f.api.action('deployment-review-job','job');const sent=f.state.calls.find(c=>c.path.endsWith('/review'));assert.equal(sent.body.observation_id,'observation');assert.equal(sent.body.acknowledgement,'CLOSE_WITHOUT_REEXECUTION_OR_SUCCESS_ATTESTATION')});
test('Operator can collect postcheck but cannot see review closure button',async()=>{const f=fixture('OPERATOR',{job:{status:'running',recovery:{can_review:true}}});await f.api.render(f.deps);await f.api.action('deployment-job','job');assert.match(f.state.dialog,/Download post-check job/);assert.ok(!f.state.dialog.includes('deployment-review-job'));await assert.rejects(f.api.action('deployment-review-job','job'),/Administrator/)});

test('A superseded post-check explains why another endpoint report is needed',async()=>{
 const f=fixture('SUPER_ADMIN',{job:{status:'indeterminate',recovery:{can_review:false,reason:'POSTCHECK_BEFORE_INSTALL_RESULT'}}});
 await f.api.render(f.deps);await f.api.action('deployment-job','job');
 assert.match(f.state.dialog,/collected before the installer result/);
 assert.ok(!f.state.dialog.includes('deployment-review-job'));
});
test('Failed job exposes recovery instructions and retains its actual failure receipt',async()=>{
 const f=fixture('SUPER_ADMIN',{job:{status:'failed',receipt:{outcome:'FAILED',exit_code:1603,post_state:'UNKNOWN'},recovery:{can_review:false,reason:'FRESH_DEVICE_POSTCHECK_REQUIRED'}}});
 await f.api.render(f.deps);await f.api.action('deployment-job','job');
 assert.match(f.state.dialog,/FAILED · exit 1603 · UNKNOWN/);assert.match(f.state.dialog,/Download post-check job/);
 assert.ok(!f.state.dialog.includes('deployment-review-job'));assert.ok(!f.state.dialog.includes('deployment-approve-job'));
});
test('Failed job with fresh recovery evidence exposes admin closure while preserving failure',async()=>{
 const f=fixture('SUPER_ADMIN',{job:{status:'failed',receipt:{outcome:'FAILED',exit_code:1603,post_state:'UNKNOWN'},recovery:{can_review:true,reason:'ADMIN_REVIEW_REQUIRED_NO_AUTOMATIC_EXECUTION'}}});
 await f.api.render(f.deps);await f.api.action('deployment-job','job');
 assert.match(f.state.dialog,/Close review without re-execution/);assert.match(f.state.dialog,/FAILED · exit 1603 · UNKNOWN/);
});
test('Monitoring failed-job details never expose export or recovery mutation controls',async()=>{
 const f=fixture('MONITORING',{job:{status:'failed',receipt:{outcome:'FAILED',exit_code:1603,post_state:'UNKNOWN'},recovery:{can_review:false,reason:'FRESH_DEVICE_POSTCHECK_REQUIRED'}}});
 await f.api.render(f.deps);await f.api.action('deployment-job','job');
 assert.match(f.state.dialog,/Recovery post-check/);assert.ok(!f.state.dialog.includes('deployment-recovery-export'));assert.ok(!f.state.dialog.includes('deployment-review-job'));
});
