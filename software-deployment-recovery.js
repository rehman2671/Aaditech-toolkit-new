import {createHash} from 'node:crypto';

const fail=(code,status=400)=>{throw Object.assign(Error(code),{httpStatus:status})};
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const hash=v=>createHash('sha256').update(v).digest('hex');
const decode=v=>typeof v==='string'?JSON.parse(v):v;
const fields=['schema_version','device_id','job_sha256','observation_id','observed_at','product_state','installer_running','pending_reboot','boot_at','source'];
const states=['running','reboot_required','indeterminate','failed'];
const iso=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(v)&&Number.isFinite(Date.parse(v));
export function validateDeploymentPostcheck(body,job,{now=Date.now(),fresh=true}={}){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==fields.length||Object.keys(body).some(k=>!fields.includes(k)))fail('INVALID_DEPLOYMENT_POSTCHECK');
 if(body.schema_version!==1||body.device_id!==job.device_id||body.job_sha256!==job.envelope_sha256||!uuid(body.observation_id)||!iso(body.observed_at)||!['PRESENT_MATCH','ABSENT','PRESENT_OTHER','UNKNOWN'].includes(body.product_state)||![true,false,null].includes(body.installer_running)||![true,false,null].includes(body.pending_reboot)||body.boot_at!==null&&!iso(body.boot_at)||body.source!=='WINDOWS_READ_ONLY_POSTCHECK')fail('POSTCHECK_JOB_MISMATCH');
 const at=Date.parse(body.observed_at),boot=body.boot_at===null?null:Date.parse(body.boot_at);
 if(at<Date.parse(job.claimed_at)-60000||boot!==null&&boot>at+60000||fresh&&(at>now+60000||at<now-300000))fail('POSTCHECK_TIME_INVALID');
 const normalized=Object.fromEntries(fields.map(k=>[k,body[k]]));
 if(Buffer.byteLength(JSON.stringify(normalized))>600)fail('POSTCHECK_TOO_LARGE');
 return normalized;
}
export function deploymentRecoveryReadiness(job,postcheck,now=Date.now()){
 const expected=job.action==='install'?'PRESENT_MATCH':'ABSENT';
 const result={can_review:false,reason:'FRESH_DEVICE_POSTCHECK_REQUIRED',expected_state:expected,observed_state:postcheck?.product_state??null,observation_id:postcheck?.observation_id??null,matches_expected:postcheck?.product_state===expected,independently_verified:false,success_attested:false};
 if(!states.includes(job.status))return {...result,reason:'JOB_NOT_AWAITING_RECOVERY_REVIEW'};
 if(!postcheck)return result;
 const at=Date.parse(postcheck.observed_at);
 if(!Number.isFinite(at)||at<now-300000||at>now+60000)return {...result,reason:'POSTCHECK_STALE_OR_FUTURE'};
 const receipt=job.receipt?decode(job.receipt):null;
 // A report taken before execution finished says nothing about the resulting state.
 if(receipt&&(!Number.isFinite(Date.parse(receipt.checked_at))||at<Date.parse(receipt.checked_at)))return {...result,reason:'POSTCHECK_BEFORE_INSTALL_RESULT'};
 if(postcheck.installer_running!==false)return {...result,reason:'INSTALLER_ACTIVE_OR_UNKNOWN'};
 if(postcheck.pending_reboot!==false)return {...result,reason:'REBOOT_PENDING_OR_UNKNOWN'};
 if(!['PRESENT_MATCH','ABSENT','PRESENT_OTHER'].includes(postcheck.product_state))return {...result,reason:'PRODUCT_STATE_UNKNOWN'};
 // Legacy reports may carry a restart exit code under another outcome.
 // The MSI code still requires an observed boot after the installer result.
 if(job.status==='reboot_required'||[3010,1641].includes(receipt?.exit_code)){
  const after=Math.max(Date.parse(receipt?.checked_at),Date.parse(job.claimed_at)),boot=Date.parse(postcheck.boot_at);
  if(!Number.isFinite(after)||!Number.isFinite(boot)||boot<=after)return {...result,reason:'BOOT_AFTER_INSTALL_RESULT_REQUIRED'};
 }
 return {...result,can_review:true,reason:'ADMIN_REVIEW_REQUIRED_NO_AUTOMATIC_EXECUTION'};
}
const latestSql="SELECT detail FROM operations_software_job_events WHERE tenant_id=? AND job_id=? AND event_type='DEVICE_POSTCHECK' ORDER BY id DESC LIMIT 1";
export async function getDeploymentRecoverySummary(db,tenant,job){
 const [rows]=await db.getPool().query(latestSql,[tenant,job.id]);
 const postcheck=rows.length?decode(rows[0].detail):null;
 return {postcheck,recovery:deploymentRecoveryReadiness(job,postcheck)};
}
export function createDeploymentRecoveryStore(db){
 const tx=async fn=>{
  if(!db.isMysqlConnected())fail('DEPLOYMENT_DATABASE_UNAVAILABLE',503);
  const c=await db.getPool().getConnection();
  try{await c.beginTransaction();const r=await fn(c);await c.commit();return r}catch(e){await c.rollback();throw e}finally{c.release()}
 };
 const deviceFence=async(c,t,job,tokenHash)=>{
  const [rows]=await c.query('SELECT device_token_hash,agent_token_revoked FROM devices WHERE tenant_id=? AND id=? FOR UPDATE',[t,job.device_id]);const d=rows[0];
  if(!d||[true,1,'1'].includes(d.agent_token_revoked)||d.device_token_hash!==job.credential_fence||tokenHash&&tokenHash!==d.device_token_hash)fail('DEVICE_CREDENTIAL_CHANGED',409);
 };
 return {
  async postcheck(t,id,deviceId,tokenHash,body){
   if(!uuid(id))fail('INVALID_JOB_ID');
   return tx(async c=>{
    const [jobs]=await c.query('SELECT * FROM operations_software_jobs WHERE tenant_id=? AND id=? AND device_id=? FOR UPDATE',[t,id,deviceId]);const j=jobs[0];
    if(!j)fail('SOFTWARE_JOB_NOT_FOUND',404);if(!j.claim_id||!j.claimed_at)fail('JOB_NOT_CLAIMED_FOR_REPORT',409);
    await deviceFence(c,t,j,tokenHash);
    const p=validateDeploymentPostcheck(body,j,{fresh:false}),encoded=JSON.stringify(p),sha=hash(encoded);
    const [history]=await c.query(latestSql,[t,id]);
    // A validated UUID has no LIKE wildcards. Search all prior observation IDs,
    // so retries remain idempotent even after the displayed timeline rolls over.
    const [duplicates]=await c.query("SELECT detail FROM operations_software_job_events WHERE tenant_id=? AND job_id=? AND event_type='DEVICE_POSTCHECK' AND detail LIKE ? LIMIT 1",[t,id,'%"observation_id":"'+p.observation_id+'"%']);
    const duplicate=duplicates[0];
    if(duplicate){if(hash(duplicate.detail)!==sha)fail('POSTCHECK_OBSERVATION_CONFLICT',409);return {id,observation_id:p.observation_id,observation_sha256:sha,duplicate:true,installer_executed:false}}
    if(!states.includes(j.status))fail('JOB_NOT_AWAITING_RECOVERY_REVIEW',409);
    validateDeploymentPostcheck(body,j);
    if(history.length&&Date.parse(decode(history[0].detail).observed_at)>=Date.parse(p.observed_at))fail('POSTCHECK_OUT_OF_ORDER',409);
    await c.query('INSERT INTO operations_software_job_events (tenant_id,job_id,actor_id,event_type,detail) VALUES (?,?,?,?,?)',[t,id,'device:'+deviceId,'DEVICE_POSTCHECK',encoded]);
    await c.query('UPDATE operations_software_jobs SET revision=revision+1 WHERE tenant_id=? AND id=?',[t,id]);
    return {id,observation_id:p.observation_id,observation_sha256:sha,duplicate:false,installer_executed:false,recovery:deploymentRecoveryReadiness(j,p)};
   });
  },
  async review(t,id,user,body){
   if(user.role!=='SUPER_ADMIN')fail('RECOVERY_REVIEW_REQUIRES_ADMIN',403);
   if(!uuid(id)||!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==4||Object.keys(body).some(k=>!['revision','observation_id','note','acknowledgement'].includes(k))||!Number.isSafeInteger(body.revision)||body.revision<1||!uuid(body.observation_id)||typeof body.note!=='string'||!body.note.trim()||body.note.length>400||/[\x00-\x1f\x7f]/.test(body.note)||body.acknowledgement!=='CLOSE_WITHOUT_REEXECUTION_OR_SUCCESS_ATTESTATION')fail('INVALID_RECOVERY_REVIEW');
   return tx(async c=>{
    const [jobs]=await c.query('SELECT * FROM operations_software_jobs WHERE tenant_id=? AND id=? FOR UPDATE',[t,id]);const j=jobs[0];if(!j)fail('SOFTWARE_JOB_NOT_FOUND',404);
    if(j.revision!==body.revision)fail('SOFTWARE_JOB_REVISION_CONFLICT',409);
    await deviceFence(c,t,j);
    const [rows]=await c.query(latestSql,[t,id]);const p=rows.length?decode(rows[0].detail):null;
    const r=deploymentRecoveryReadiness(j,p);
    if(!r.can_review||p.observation_id!==body.observation_id)fail('RECOVERY_REVIEW_NOT_READY',409);
    const status=r.matches_expected?'reviewed_match':'reviewed_no_match';
    await c.query('UPDATE operations_software_jobs SET status=?,revision=revision+1 WHERE tenant_id=? AND id=?',[status,t,id]);
    await c.query('INSERT INTO operations_software_job_events (tenant_id,job_id,actor_id,event_type,detail) VALUES (?,?,?,?,?)',[t,id,String(user.id),'ADMIN_RECOVERY_REVIEW',JSON.stringify({observation_id:p.observation_id,product_state:p.product_state,note:body.note.trim(),success_attested:false})]);
    return {id,status,revision:j.revision+1,execution_authorized:false,independently_verified:false,success_attested:false};
   });
  }
 };
}
export function registerDeploymentRecoveryRoutes({app,db,base,wrap,agent,agentLimiter}){
 const store=createDeploymentRecoveryStore(db);
 app.post('/api/v1/agent/software-jobs/:id/postcheck',agentLimiter,agent(async(req,res,d,tokenHash)=>res.json(await store.postcheck(d.tenant_id,req.params.id,d.id,tokenHash,req.body))));
 app.post(base+'/jobs/:id/review',wrap(true,async(req,res,t)=>res.json(await store.review(t,req.params.id,req.user,req.body))));
}
