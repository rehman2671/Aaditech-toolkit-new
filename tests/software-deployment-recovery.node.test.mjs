import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {validateDeploymentPostcheck as validate,deploymentRecoveryReadiness as ready,createDeploymentRecoveryStore} from '../software-deployment-recovery.js';
const now=Date.now(),job={device_id:randomUUID(),envelope_sha256:'a'.repeat(64),claimed_at:new Date(now-3600000),action:'install',status:'running'};
const probe=(v={})=>({schema_version:1,device_id:job.device_id,job_sha256:job.envelope_sha256,observation_id:randomUUID(),observed_at:new Date(now).toISOString(),product_state:'PRESENT_MATCH',installer_running:false,pending_reboot:false,boot_at:new Date(now-7200000).toISOString(),source:'WINDOWS_READ_ONLY_POSTCHECK',...v});
test('Canonical observation fits existing bounded audit event and exact-order hash',()=>{const p=probe();assert.deepEqual(validate(Object.fromEntries(Object.entries(p).reverse()),job,{now}),p);assert.ok(Buffer.byteLength(JSON.stringify(p))<=600)});
for(const [name,v] of Object.entries({wrongDevice:{device_id:randomUUID()},wrongHash:{job_sha256:'b'.repeat(64)},badId:{observation_id:'bad'},stale:{observed_at:new Date(now-300001).toISOString()},future:{observed_at:new Date(now+60001).toISOString()},beforeClaim:{observed_at:new Date(now-7200000).toISOString()},futureBoot:{boot_at:new Date(now+120000).toISOString()},badSource:{source:'OPERATOR_IMPORT'},badState:{product_state:'SUCCESS'},coercedBoolean:{installer_running:'false'},undefinedBoolean:{pending_reboot:undefined},extra:{execute:true},missingTime:{observed_at:undefined}}))test('Reject postcheck '+name,()=>assert.throws(()=>validate(probe(v),job,{now})));
test('Null observations stay unknown; active installer and pending reboot prohibit review',()=>{for(const [v,reason] of [[{installer_running:null},'INSTALLER_ACTIVE_OR_UNKNOWN'],[{installer_running:true},'INSTALLER_ACTIVE_OR_UNKNOWN'],[{pending_reboot:null},'REBOOT_PENDING_OR_UNKNOWN'],[{pending_reboot:true},'REBOOT_PENDING_OR_UNKNOWN'],[{product_state:'UNKNOWN'},'PRODUCT_STATE_UNKNOWN']]){const r=ready(job,probe(v),now);assert.equal(r.can_review,false);assert.equal(r.reason,reason)}});
test('Fresh matching or mismatching report permits admin review but never success attestation',()=>{for(const product_state of ['PRESENT_MATCH','PRESENT_OTHER','ABSENT']){const r=ready(job,probe({product_state}),now);assert.equal(r.can_review,true);assert.equal(r.matches_expected,product_state==='PRESENT_MATCH');assert.equal(r.success_attested,false);assert.equal(r.independently_verified,false)}});
test('Reboot-required job needs a boot after its installer result',()=>{const j={...job,status:'reboot_required',receipt:{checked_at:new Date(now-600000).toISOString()}};for(const boot_at of [null,new Date(now-7200000).toISOString()])assert.equal(ready(j,probe({boot_at}),now).can_review,false);assert.equal(ready(j,probe({boot_at:new Date(now-300000).toISOString()}),now).can_review,true)});

test('A fresh observation collected before a later installer result cannot close review',()=>{
 const j={...job,status:'indeterminate',receipt:{checked_at:new Date(now-1000).toISOString(),exit_code:null}};
 const r=ready(j,probe({observed_at:new Date(now-2000).toISOString()}),now);
 assert.equal(r.can_review,false);assert.equal(r.reason,'POSTCHECK_BEFORE_INSTALL_RESULT');
 assert.equal(ready(j,probe(),now).can_review,true);
});

test('MSI exit 1641 requires a subsequent observed boot even when outcome is indeterminate',()=>{
 const j={...job,status:'indeterminate',receipt:{checked_at:new Date(now-600000).toISOString(),exit_code:1641}};
 for(const boot_at of [null,new Date(now-7200000).toISOString()])assert.equal(ready(j,probe({boot_at}),now).can_review,false);
 assert.equal(ready(j,probe({boot_at:new Date(now-300000).toISOString()}),now).can_review,true);
});
test('Legacy 3010 reports require a later boot even if their job is running or indeterminate',()=>{
 for(const status of ['running','indeterminate']){
  const j={...job,status,receipt:{checked_at:new Date(now-600000).toISOString(),exit_code:3010,outcome:'INDETERMINATE'}};
  for(const boot_at of [null,new Date(now-7200000).toISOString()]){
   const r=ready(j,probe({boot_at}),now);assert.equal(r.can_review,false);assert.equal(r.reason,'BOOT_AFTER_INSTALL_RESULT_REQUIRED');
  }
  const r=ready(j,probe({boot_at:new Date(now-300000).toISOString()}),now);
  assert.equal(r.can_review,true);assert.equal(r.success_attested,false);
 }
});
test('Freshness expires and reviewed jobs never become executable or reviewable again',()=>{assert.equal(ready(job,probe(),now+300001).can_review,false);for(const status of ['requested','approved','reviewed_match','reviewed_no_match','device_reported','cancelled'])assert.equal(ready({...job,status},probe(),now).can_review,false)});
test('Uninstall review compares against absent state',()=>{assert.equal(ready({...job,action:'uninstall'},probe({product_state:'ABSENT'}),now).matches_expected,true);assert.equal(ready({...job,action:'uninstall'},probe(),now).matches_expected,false)});
test('A failed installer still requires fresh recovery evidence',()=>{
 const j={...job,status:'failed',receipt:{outcome:'FAILED',exit_code:1603,post_state:'UNKNOWN',checked_at:new Date(now-1000).toISOString()}};
 assert.equal(ready(j,null,now).reason,'FRESH_DEVICE_POSTCHECK_REQUIRED');
 const unknown=ready(j,probe({product_state:'UNKNOWN'}),now);
 assert.equal(unknown.can_review,false);assert.equal(unknown.reason,'PRODUCT_STATE_UNKNOWN');
});
test('Failure recovery permits administrative review without rewriting the original failure',()=>{
 const j={...job,status:'failed',receipt:{outcome:'FAILED',exit_code:1603,post_state:'UNKNOWN',checked_at:new Date(now-1000).toISOString()}},original=JSON.stringify(j.receipt);
 for(const product_state of ['ABSENT','PRESENT_MATCH','PRESENT_OTHER']){
  const r=ready(j,probe({product_state}),now);
  assert.equal(r.can_review,true);assert.equal(r.success_attested,false);assert.equal(r.independently_verified,false);
 }
 assert.equal(JSON.stringify(j.receipt),original);
});
test('Review denies non-admin, missing acknowledgement, oversized reason before database access',async()=>{const store=createDeploymentRecoveryStore({isMysqlConnected(){throw Error('Unexpected database access')}}),id=randomUUID(),body={revision:1,observation_id:randomUUID(),note:'Reviewed fixture',acknowledgement:'CLOSE_WITHOUT_REEXECUTION_OR_SUCCESS_ATTESTATION'};await assert.rejects(store.review('tenant',id,{role:'OPERATOR'},body),/RECOVERY_REVIEW_REQUIRES_ADMIN/);for(const v of [{acknowledgement:'yes'},{revision:0},{note:'x'.repeat(401)},{execute:true}])await assert.rejects(store.review('tenant',id,{role:'SUPER_ADMIN'},{...body,...v}),/INVALID_RECOVERY_REVIEW/)});
