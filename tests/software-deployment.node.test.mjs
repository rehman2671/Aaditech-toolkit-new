import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {validatePackage,makeExecutionEnvelope,validateExecutionReceipt,registerDeploymentRoutes} from '../software-deployment.js';
const tenant=randomUUID(),id=randomUUID(),device=randomUUID(),claim=randomUUID();
const pkg=(v={})=>({name:'Fixture Editor',publisher:'Fixture Publisher',version:'1.2.3',product_code:'{12345678-1234-1234-1234-123456789ABC}',msi_sha256:'a'.repeat(64),signer_sha256:'b'.repeat(64),source_url:'https://vendor.example/editor.msi',...v});
const job={id,tenant_id:tenant,device_id:device,hostname:'LAB-PC',action:'install',claim_id:claim,claimed_at:new Date()};
const e=makeExecutionEnvelope(job,pkg());Object.assign(job,{envelope:e.bytes,envelope_sha256:e.sha256});
const receipt=(v={})=>({schema_version:1,job_id:id,job_sha256:e.sha256,claim_id:claim,device_id:device,hostname:'LAB-PC',action:'install',msi_sha256:pkg().msi_sha256,signer_sha256:pkg().signer_sha256,product_code:pkg().product_code,outcome:'POSTCHECK_MATCH',exit_code:0,post_state:'PRESENT_MATCH',checked_at:new Date().toISOString(),source:'WINDOWS_ADMIN_LOCAL_EXECUTOR',...v});
test('Package identity is exact and normalized with bounded MSI version',()=>{assert.equal(validatePackage(pkg({msi_sha256:'A'.repeat(64)})).msi_sha256,'a'.repeat(64));assert.equal(validatePackage(pkg({version:'255.255.65535'})).version,'255.255.65535')});
for(const [name,v] of Object.entries({unknown:{command:'calc'},newline:{name:'bad\nname'},version:{version:'256.0.1'},twoParts:{version:'1.2'},guid:{product_code:'bad'},hash:{msi_sha256:'a'},http:{source_url:'http://vendor.example/a.msi'},credentials:{source_url:'https://u:p@vendor.example/a.msi'},query:{source_url:'https://vendor.example/a.msi?token=x'},fragment:{source_url:'https://vendor.example/a.msi#x'},port:{source_url:'https://vendor.example:8443/a.msi'},extension:{source_url:'https://vendor.example/a.exe'}}))test('Reject package '+name,()=>assert.throws(()=>validatePackage(pkg(v))));
test('Envelope binds tenant device action identity and expires in 24 hours',()=>{assert.equal(e.sha256,createHash('sha256').update(e.bytes).digest('hex'));assert.equal(e.payload.device_id,device);assert.equal(Date.parse(e.payload.expires_at)-Date.parse(e.payload.approved_at),86400000);assert.equal(e.bytes,makeExecutionEnvelope(job,pkg(),new Date(e.payload.approved_at)).bytes)});
test('Receipt order is normalized and exact retry hashes remain stable',()=>{const r=receipt();assert.deepEqual(validateExecutionReceipt(Object.fromEntries(Object.entries(r).reverse()),job),r)});

test('Receipt cannot predate its execution claim even while the approved document remains valid',()=>{
 const j={...job,claimed_at:new Date(Date.now()+180000)};
 assert.throws(()=>validateExecutionReceipt(receipt(),j),/RECEIPT_JOB_MISMATCH/);
 assert.throws(()=>validateExecutionReceipt(receipt(),{...job,claimed_at:null}),/RECEIPT_JOB_MISMATCH/);
});
for(const [name,v] of Object.entries({wrongDevice:{device_id:randomUUID()},wrongClaim:{claim_id:randomUUID()},wrongHash:{job_sha256:'c'.repeat(64)},future:{checked_at:new Date(Date.now()+120000).toISOString()},old:{checked_at:'2000-01-01T00:00:00Z'},pretendSuccess:{exit_code:3010},badState:{post_state:'ABSENT'},noChangeExecuted:{outcome:'NO_CHANGE',exit_code:0},rebootWrongCode:{outcome:'REBOOT_REQUIRED',exit_code:0},failureZero:{outcome:'FAILED',exit_code:0},unknownField:{execute:true},noClaim:{claim_id:undefined},staffSource:{source:'OPERATOR_IMPORT'}}))test('Reject receipt '+name,()=>assert.throws(()=>validateExecutionReceipt(receipt(v),job)));
test('Reboot and timeout remain separate outcomes; uninstall expects absence',()=>{assert.equal(validateExecutionReceipt(receipt({outcome:'REBOOT_REQUIRED',exit_code:3010}),job).outcome,'REBOOT_REQUIRED');assert.equal(validateExecutionReceipt(receipt({outcome:'INDETERMINATE',exit_code:null,post_state:'UNKNOWN'}),job).outcome,'INDETERMINATE');const j={...job,action:'uninstall'};assert.equal(validateExecutionReceipt(receipt({action:'uninstall',post_state:'ABSENT'}),j).post_state,'ABSENT')});
for(const [exit_code,outcome] of [[3010,'FAILED'],[3010,'INDETERMINATE'],[1641,'FAILED']])test(`Reboot exit ${exit_code} cannot be relabeled ${outcome}`,()=>{
 assert.throws(()=>validateExecutionReceipt(receipt({exit_code,outcome,post_state:'UNKNOWN'}),job),/INVALID_EXECUTION_OUTCOME/);
});
test('1641 remains an indeterminate restart result without claiming successful recovery',()=>{
 const r=validateExecutionReceipt(receipt({exit_code:1641,outcome:'INDETERMINATE',post_state:'UNKNOWN'}),job);
 assert.equal(r.exit_code,1641);assert.equal(r.outcome,'INDETERMINATE');assert.equal(r.post_state,'UNKNOWN');
});
test('Role, tenant, query and endpoint credential denials happen before database access',async()=>{
 const routes=[];const app=Object.fromEntries(['get','post','patch'].map(method=>[method,(path,...handlers)=>routes.push({method,path,handler:handlers.at(-1)})]));registerDeploymentRoutes(app,{isMysqlConnected(){throw Error('Unexpected database access')}});
 const call=async(method,path,req)=>{const res={code:200,set(){return this},status(v){this.code=v;return this},json(v){this.body=v}};await routes.find(r=>r.method===method&&r.path===path).handler({params:{id},query:{},headers:{},...req},res);return res};
 const base='/api/v1/operations/software-deployment',user={id:1,tenant_id:tenant,role:'MONITORING'};
 assert.equal((await call('post',base+'/packages',{user,body:pkg()})).code,403);
 assert.equal((await call('get',base,{user:{role:'SUPER_ADMIN'}})).code,403);
 assert.equal((await call('get',base,{user,query:{tenant_id:randomUUID()}})).code,400);
 for(const authType of ['jwt',undefined,'agent'])assert.equal((await call('post','/api/v1/agent/software-jobs/:id/claim',{authType,user,device:{tenant_id:tenant},body:{}})).code,403);
 assert.equal((await call('patch',base+'/packages/:id',{user:{...user,role:'OPERATOR'},body:{revision:1,status:'approved',note:'fixture'}})).code,403);
});
