import {randomUUID,createHash} from 'node:crypto';
import {operationsScope} from './operations-center.js';
import {getDeploymentRecoverySummary,registerDeploymentRecoveryRoutes} from './software-deployment-recovery.js';

const fail=(code,status=400)=>{throw Object.assign(Error(code),{httpStatus:status})};
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/i.test(v);
const clean=(v,max)=>{if(typeof v!=='string'||!v.trim()||v.length>max||/[\x00-\x1f\x7f]/.test(v))fail('INVALID_PACKAGE_FIELD');return v.trim()};
const keys=(v,allowed)=>{if(!object(v)||Object.keys(v).some(k=>!allowed.includes(k)))fail('INVALID_DEPLOYMENT_DOCUMENT')};
const decode=v=>typeof v==='string'?JSON.parse(v):v;
const digest=v=>createHash('sha256').update(v).digest('hex');
const active=d=>d&&hex(d.device_token_hash)&&![true,1,'1'].includes(d.agent_token_revoked);
const admin=u=>{if(u.role!=='SUPER_ADMIN')fail('PACKAGE_APPROVAL_REQUIRES_ADMIN',403)};
export function validatePackage(body){
 keys(body,['name','publisher','version','product_code','msi_sha256','signer_sha256','source_url']);
 const p={name:clean(body.name,256),publisher:clean(body.publisher,256),version:clean(body.version,32),product_code:clean(body.product_code,38).toUpperCase(),msi_sha256:body.msi_sha256,signer_sha256:body.signer_sha256,source_url:clean(body.source_url,1024)};
 const parts=p.version.split('.');if(parts.length!==3||parts.some((n,i)=>!/^\d{1,5}$/.test(n)||Number(n)>(i===2?65535:255))||!/^\{[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12}\}$/.test(p.product_code)||!hex(p.msi_sha256)||!hex(p.signer_sha256))fail('INVALID_MSI_IDENTITY');
 let url;try{url=new URL(p.source_url)}catch{fail('INVALID_PACKAGE_URL')}
 if(url.protocol!=='https:'||url.username||url.password||url.hash||url.search||url.port&&url.port!=='443'||!url.pathname.toLowerCase().endsWith('.msi'))fail('INVALID_PACKAGE_URL');
 return {...p,msi_sha256:p.msi_sha256.toLowerCase(),signer_sha256:p.signer_sha256.toLowerCase(),source_url:url.href};
}
export function makeExecutionEnvelope(job,p,approvedAt=new Date()){
 const payload={schema_version:1,job_id:job.id,tenant_id:job.tenant_id,device_id:job.device_id,hostname:job.hostname,action:job.action,package:{name:p.name,publisher:p.publisher,version:p.version,product_code:p.product_code,msi_sha256:p.msi_sha256,signer_sha256:p.signer_sha256,source_url:p.source_url},approved_at:approvedAt.toISOString(),expires_at:new Date(approvedAt.getTime()+86400000).toISOString()};
 const bytes=JSON.stringify(payload);return {payload,bytes,sha256:digest(bytes)};
}
export function validateExecutionReceipt(body,job){
 keys(body,['schema_version','job_id','job_sha256','claim_id','device_id','hostname','action','msi_sha256','signer_sha256','product_code','outcome','exit_code','post_state','checked_at','source']);
 // Allow the same bounded endpoint clock skew as enrollment/post-check reporting.
 // Approval alone cannot establish when an execution claim was actually issued.
 if(!Number.isFinite(Date.parse(job.claimed_at))||Date.parse(body.checked_at)<Date.parse(job.claimed_at)-60000)fail('RECEIPT_JOB_MISMATCH');
 const e=decode(job.envelope),allowed=['NO_CHANGE','POSTCHECK_MATCH','REBOOT_REQUIRED','FAILED','INDETERMINATE'];
 if(!e||body.schema_version!==1||!uuid(body.claim_id)||body.claim_id!==job.claim_id||body.job_id!==job.id||body.job_sha256!==job.envelope_sha256||body.device_id!==job.device_id||typeof body.hostname!=='string'||body.hostname.toLowerCase()!==job.hostname.toLowerCase()||body.action!==job.action||body.msi_sha256!==e.package.msi_sha256||body.signer_sha256!==e.package.signer_sha256||body.product_code!==e.package.product_code||body.source!=='WINDOWS_ADMIN_LOCAL_EXECUTOR'||!allowed.includes(body.outcome)||!['PRESENT_MATCH','ABSENT','PRESENT_OTHER','UNKNOWN'].includes(body.post_state)||body.exit_code!==null&&(!Number.isSafeInteger(body.exit_code)||body.exit_code<0||body.exit_code>2147483647)||typeof body.checked_at!=='string'||!/^\d{4}-\d{2}-\d{2}T/.test(body.checked_at)||!Number.isFinite(Date.parse(body.checked_at))||Date.parse(body.checked_at)>Date.now()+60000||Date.parse(body.checked_at)<Date.parse(e.approved_at)-60000||Date.parse(body.checked_at)>Date.parse(e.expires_at)+3600000)fail('RECEIPT_JOB_MISMATCH');
 const expected=job.action==='install'?'PRESENT_MATCH':'ABSENT';
 // Restart result codes cannot be relabeled to release a product's recovery hold.
 if(body.exit_code===3010&&body.outcome!=='REBOOT_REQUIRED'||body.exit_code===1641&&body.outcome!=='INDETERMINATE')fail('INVALID_EXECUTION_OUTCOME');
 if(body.outcome==='NO_CHANGE'&&(body.post_state!==expected||body.exit_code!==null)||body.outcome==='POSTCHECK_MATCH'&&(body.post_state!==expected||body.exit_code!==0)||body.outcome==='REBOOT_REQUIRED'&&body.exit_code!==3010||body.outcome==='FAILED'&&(body.exit_code===null||body.exit_code===0))fail('INVALID_EXECUTION_OUTCOME');
 // Normalize order before hashing, so an identical retry is idempotent.
 return Object.fromEntries(['schema_version','job_id','job_sha256','claim_id','device_id','hostname','action','msi_sha256','signer_sha256','product_code','outcome','exit_code','post_state','checked_at','source'].map(k=>[k,body[k]]));
}
export function createDeploymentStore(db){
 const pool=()=>{if(!db.isMysqlConnected())fail('DEPLOYMENT_DATABASE_UNAVAILABLE',503);return db.getPool()};
 const query=async(sql,args)=>{const [rows]=await pool().query(sql,args);return rows};
 const tx=async fn=>{const c=await pool().getConnection();try{await c.beginTransaction();const r=await fn(c);await c.commit();return r}catch(e){await c.rollback();throw e}finally{c.release()}};
 const event=async(c,t,id,actor,type,detail)=>c.query('INSERT INTO operations_software_job_events (tenant_id,job_id,actor_id,event_type,detail) VALUES (?,?,?,?,?)',[t,id,String(actor),type,detail]);
 const detail=async(t,id)=>{if(!uuid(id))fail('INVALID_JOB_ID');const rows=await query('SELECT * FROM operations_software_jobs WHERE tenant_id=? AND id=?',[t,id]);if(!rows[0])fail('SOFTWARE_JOB_NOT_FOUND',404);const receipt=rows[0].receipt?decode(rows[0].receipt):null;return {...rows[0],envelope:undefined,credential_fence:undefined,claim_id:undefined,receipt:receipt?{...receipt,claim_id:undefined}:null,events:await query('SELECT actor_id,event_type,detail,created_at FROM operations_software_job_events WHERE tenant_id=? AND job_id=? ORDER BY id DESC LIMIT 100',[t,id]).then(rows=>rows.reverse()),...await getDeploymentRecoverySummary(db,t,rows[0]),automatic_execution:false,receipt_source:receipt?'ENROLLED_DEVICE':null,independently_verified:false}};
 return {query,detail,
  async packages(t){return query('SELECT * FROM operations_software_packages WHERE tenant_id=? ORDER BY created_at DESC LIMIT 200',[t])},
  async jobs(t){return query('SELECT id,package_id,device_id,hostname,action,status,revision,requested_by,approved_by,created_at,approved_at,reported_at FROM operations_software_jobs WHERE tenant_id=? ORDER BY created_at DESC LIMIT 100',[t])},
  async createPackage(t,actor,body){const p=validatePackage(body),id=randomUUID();await tx(async c=>{
   // Serialize the tenant catalog limit, including an empty catalog.
   const [owner]=await c.query('SELECT id FROM tenants WHERE id=? FOR UPDATE',[t]);if(!owner.length)fail('TENANT_NOT_FOUND',403);
   const [[count]]=await c.query('SELECT COUNT(*) n FROM operations_software_packages WHERE tenant_id=?',[t]);if(count.n>=200)fail('PACKAGE_CATALOG_LIMIT',409);
   await c.query('INSERT INTO operations_software_packages (id,tenant_id,name,publisher,version,product_code,msi_sha256,signer_sha256,source_url,created_by) VALUES (?,?,?,?,?,?,?,?,?,?)',[id,t,p.name,p.publisher,p.version,p.product_code,p.msi_sha256,p.signer_sha256,p.source_url,String(actor)]);
  });return {id,...p,status:'draft',revision:1}},
  async changePackage(t,id,user,body){admin(user);keys(body,['revision','status','note']);if(!uuid(id)||!Number.isSafeInteger(body.revision)||!['approved','retired'].includes(body.status))fail('INVALID_PACKAGE_TRANSITION');const note=clean(body.note,500);
   return tx(async c=>{const [rows]=await c.query('SELECT status,revision FROM operations_software_packages WHERE tenant_id=? AND id=? FOR UPDATE',[t,id]);const p=rows[0];if(!p)fail('PACKAGE_NOT_FOUND',404);if(p.revision!==body.revision)fail('PACKAGE_REVISION_CONFLICT',409);if(p.status==='retired'||p.status==='approved'&&body.status==='approved')fail('INVALID_PACKAGE_TRANSITION',409);
    if(body.status==='approved')await c.query('UPDATE operations_software_packages SET status=?,revision=revision+1,approved_by=?,approval_note=?,approved_at=NOW(3) WHERE tenant_id=? AND id=?',[body.status,String(user.id),note,t,id]);else await c.query('UPDATE operations_software_packages SET status=?,revision=revision+1 WHERE tenant_id=? AND id=?',[body.status,t,id]);
    await c.query('INSERT INTO operations_software_package_events (tenant_id,package_id,actor_id,event_type,detail) VALUES (?,?,?,?,?)',[t,id,String(user.id),body.status.toUpperCase(),note]);return {id,status:body.status,revision:p.revision+1};
   })},
  async requestJob(t,user,body){keys(body,['package_id','device_id','action','note']);if(!uuid(body.package_id)||!uuid(body.device_id)||!['install','uninstall'].includes(body.action))fail('INVALID_SOFTWARE_JOB');const note=clean(body.note,500),id=randomUUID();
   return tx(async c=>{await c.query('SELECT id FROM tenants WHERE id=? FOR UPDATE',[t]);const [[pending]]=await c.query("SELECT COUNT(*) n FROM operations_software_jobs WHERE tenant_id=? AND status IN ('requested','approved','running','indeterminate','reboot_required','failed')",[t]);if(pending.n>=200)fail('SOFTWARE_PENDING_JOB_LIMIT',409);const [packages]=await c.query('SELECT * FROM operations_software_packages WHERE tenant_id=? AND id=? FOR UPDATE',[t,body.package_id]);if(packages[0]?.status!=='approved')fail('PACKAGE_NOT_APPROVED',409);
    const [devices]=await c.query('SELECT id,hostname,device_token_hash,agent_token_revoked FROM devices WHERE tenant_id=? AND id=? FOR UPDATE',[t,body.device_id]);if(!active(devices[0]))fail('DEVICE_CREDENTIAL_NOT_ACTIVE',409);const d=devices[0];if(!/^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/.test(d.hostname))fail('UNSUPPORTED_WINDOWS_HOSTNAME');
    const [open]=await c.query("SELECT j.id FROM operations_software_jobs j INNER JOIN operations_software_packages p ON p.id=j.package_id AND p.tenant_id=j.tenant_id WHERE j.tenant_id=? AND j.device_id=? AND p.product_code=? AND j.status IN ('requested','approved','running','indeterminate','reboot_required','failed') LIMIT 1",[t,d.id,packages[0].product_code]);if(open.length)fail('DEVICE_PRODUCT_JOB_ALREADY_OPEN',409);
    await c.query('INSERT INTO operations_software_jobs (id,tenant_id,package_id,device_id,hostname,credential_fence,action,requested_by,request_note) VALUES (?,?,?,?,?,?,?,?,?)',[id,t,body.package_id,d.id,d.hostname,d.device_token_hash,body.action,String(user.id),note]);await event(c,t,id,user.id,'REQUESTED',note);return {id,status:'requested',revision:1,automatic_execution:false};
   })},
  async transitionJob(t,id,user,body){keys(body,['revision','status','note']);if(!uuid(id)||!Number.isSafeInteger(body.revision)||!['approved','rejected','cancelled'].includes(body.status))fail('INVALID_JOB_TRANSITION');if(body.status!=='cancelled')admin(user);const note=clean(body.note,500);
   return tx(async c=>{const [jobs]=await c.query('SELECT * FROM operations_software_jobs WHERE tenant_id=? AND id=? FOR UPDATE',[t,id]);const j=jobs[0];if(!j)fail('SOFTWARE_JOB_NOT_FOUND',404);if(j.revision!==body.revision)fail('SOFTWARE_JOB_REVISION_CONFLICT',409);if(j.status!=='requested'&&!(j.status==='approved'&&body.status==='cancelled'))fail('INVALID_JOB_TRANSITION',409);
    let envelope=null;
    if(body.status==='approved'){
     const [packages]=await c.query('SELECT * FROM operations_software_packages WHERE tenant_id=? AND id=? FOR UPDATE',[t,j.package_id]);if(packages[0]?.status!=='approved')fail('PACKAGE_NOT_APPROVED',409);
     const [devices]=await c.query('SELECT device_token_hash,agent_token_revoked,hostname FROM devices WHERE tenant_id=? AND id=? FOR UPDATE',[t,j.device_id]);if(!active(devices[0])||devices[0].device_token_hash!==j.credential_fence||devices[0].hostname!==j.hostname)fail('DEVICE_CREDENTIAL_CHANGED',409);
     envelope=makeExecutionEnvelope(j,packages[0]);
    }
    await c.query('UPDATE operations_software_jobs SET status=?,revision=revision+1,envelope=?,envelope_sha256=?,approved_by=?,approved_at=? WHERE tenant_id=? AND id=?',[body.status,envelope?.bytes??j.envelope,envelope?.sha256??j.envelope_sha256,envelope?String(user.id):j.approved_by,envelope?new Date(envelope.payload.approved_at):j.approved_at,t,id]);await event(c,t,id,user.id,body.status.toUpperCase(),note);return {id,status:body.status,revision:j.revision+1,automatic_execution:false};
   })},
  async exportJob(t,id,{recovery=false}={}){if(!uuid(id))fail('INVALID_JOB_ID');const rows=await query('SELECT j.*,p.status AS package_status,d.device_token_hash,d.agent_token_revoked FROM operations_software_jobs j INNER JOIN operations_software_packages p ON p.id=j.package_id AND p.tenant_id=j.tenant_id INNER JOIN devices d ON d.id=j.device_id AND d.tenant_id=j.tenant_id WHERE j.tenant_id=? AND j.id=?',[t,id]);const j=rows[0];if(!j)fail('SOFTWARE_JOB_NOT_FOUND',404);if((recovery?(!j.claim_id||!j.claimed_at):(j.status!=='approved'||j.package_status!=='approved'))||!active(j)||j.device_token_hash!==j.credential_fence)fail('SOFTWARE_JOB_NOT_EXECUTABLE',409);const bytes=typeof j.envelope==='string'?j.envelope:JSON.stringify(j.envelope);if(digest(bytes)!==j.envelope_sha256||!recovery&&Date.parse(decode(bytes).expires_at)<=Date.now())fail('SOFTWARE_JOB_EXPIRED_OR_CHANGED',409);return {bytes,sha256:j.envelope_sha256}},
  async claim(t,id,deviceId,tokenHash,sha){if(!uuid(id)||!uuid(deviceId)||!hex(sha))fail('INVALID_EXECUTION_CLAIM');return tx(async c=>{
   const [rows]=await c.query('SELECT * FROM operations_software_jobs WHERE tenant_id=? AND id=? AND device_id=? FOR UPDATE',[t,id,deviceId]);const j=rows[0];if(!j)fail('SOFTWARE_JOB_NOT_FOUND',404);if(j.status!=='approved'||j.envelope_sha256!==sha)fail('SOFTWARE_JOB_NOT_EXECUTABLE',409);
   const [packages]=await c.query('SELECT status FROM operations_software_packages WHERE tenant_id=? AND id=? FOR UPDATE',[t,j.package_id]);if(packages[0]?.status!=='approved'||digest(typeof j.envelope==='string'?j.envelope:JSON.stringify(j.envelope))!==sha||Date.parse(decode(j.envelope).expires_at)<=Date.now())fail('SOFTWARE_JOB_EXPIRED_OR_REVOKED',409);
   const [devices]=await c.query('SELECT device_token_hash,agent_token_revoked,hostname FROM devices WHERE tenant_id=? AND id=? FOR UPDATE',[t,deviceId]);if(!active(devices[0])||devices[0].device_token_hash!==tokenHash||tokenHash!==j.credential_fence||devices[0].hostname!==j.hostname)fail('DEVICE_CREDENTIAL_CHANGED',409);
   const claim=randomUUID();await c.query("UPDATE operations_software_jobs SET status='running',claim_id=?,claimed_at=NOW(3),revision=revision+1 WHERE tenant_id=? AND id=?",[claim,t,id]);await event(c,t,id,'device:'+deviceId,'DEVICE_CLAIMED','One execution claim issued; a lost response must not trigger re-execution.');return {job_id:id,job_sha256:sha,claim_id:claim,execution_claimed:true};
  })},
  async receipt(t,id,deviceId,tokenHash,body){if(!uuid(id))fail('INVALID_JOB_ID');return tx(async c=>{
   const [rows]=await c.query('SELECT * FROM operations_software_jobs WHERE tenant_id=? AND id=? AND device_id=? FOR UPDATE',[t,id,deviceId]);const j=rows[0];if(!j)fail('SOFTWARE_JOB_NOT_FOUND',404);if(!['running','device_reported','reboot_required','failed','indeterminate','reviewed_match','reviewed_no_match'].includes(j.status))fail('JOB_NOT_CLAIMED_FOR_REPORT',409);
   const [devices]=await c.query('SELECT device_token_hash,agent_token_revoked FROM devices WHERE tenant_id=? AND id=? FOR UPDATE',[t,deviceId]);if(!active(devices[0])||devices[0].device_token_hash!==tokenHash||tokenHash!==j.credential_fence)fail('DEVICE_CREDENTIAL_CHANGED',409);
   const r=validateExecutionReceipt(body,j),encoded=JSON.stringify(r),sha=digest(encoded);
   if(j.receipt){if(j.receipt_sha256!==sha)fail('SOFTWARE_RECEIPT_CONFLICT',409);return {id,status:j.status,job_sha256:j.envelope_sha256,receipt_sha256:sha,duplicate:true,independently_verified:false}}
   if(['reviewed_match','reviewed_no_match'].includes(j.status))fail('JOB_ALREADY_REVIEWED',409);
   const status=r.outcome==='REBOOT_REQUIRED'?'reboot_required':r.outcome==='FAILED'?'failed':r.outcome==='INDETERMINATE'?'indeterminate':'device_reported';
   await c.query('UPDATE operations_software_jobs SET status=?,revision=revision+1,receipt=?,receipt_sha256=?,reported_at=NOW(3) WHERE tenant_id=? AND id=?',[status,encoded,sha,t,id]);await event(c,t,id,'device:'+deviceId,'DEVICE_RECEIPT',r.outcome+'; authenticated endpoint report, not independent attestation');return {id,status,job_sha256:j.envelope_sha256,receipt_sha256:sha,duplicate:false,independently_verified:false};
  })}
 };
}
export function registerDeploymentRoutes(app,db,agentLimiter=(req,res,next)=>next()){
 const store=createDeploymentStore(db),base='/api/v1/operations/software-deployment';
 const wrap=(write,fn)=>async(req,res)=>{try{const t=operationsScope(req.user,write);if(Object.keys(req.query||{}).length)fail('UNSUPPORTED_DEPLOYMENT_QUERY');res.set('Cache-Control','no-store');await fn(req,res,t)}catch(e){res.status(e.httpStatus||503).json({error:e.httpStatus?e.message:'SOFTWARE_DEPLOYMENT_UNAVAILABLE'})}};
 app.get(base,wrap(false,async(req,res,t)=>{const [packages,jobs,devices]=await Promise.all([store.packages(t),store.jobs(t),db.getDevices({tenant_id:t})]);res.json({mode:'OPERATOR_ASSISTED_MSI',automatic_execution:false,packages,jobs,devices:devices.filter(active).map(d=>({id:d.id,hostname:d.hostname})),limits:{packages:200,jobs_returned:100},notice:'Catalog metadata is operator supplied. Execution requires a local Administrator, Windows package verification and a fresh enrolled-device claim. Receipts are endpoint reports, not independent attestation.'})}));
 app.post(base+'/packages',wrap(true,async(req,res,t)=>res.status(201).json(await store.createPackage(t,req.user.id,req.body))));
 app.patch(base+'/packages/:id',wrap(true,async(req,res,t)=>res.json(await store.changePackage(t,req.params.id,req.user,req.body))));
 app.post(base+'/jobs',wrap(true,async(req,res,t)=>res.status(201).json(await store.requestJob(t,req.user,req.body))));
 app.get(base+'/jobs/:id',wrap(false,async(req,res,t)=>res.json(await store.detail(t,req.params.id))));
 app.patch(base+'/jobs/:id',wrap(true,async(req,res,t)=>res.json(await store.transitionJob(t,req.params.id,req.user,req.body))));
 app.get(base+'/jobs/:id/envelope',wrap(true,async(req,res,t)=>{const r=await store.exportJob(t,req.params.id);res.set('X-Job-SHA256',r.sha256).set('Content-Disposition','attachment; filename="software-job-'+req.params.id+'.json"').type('application/json').send(r.bytes)}));
 app.get(base+'/jobs/:id/recovery-envelope',wrap(true,async(req,res,t)=>{const r=await store.exportJob(t,req.params.id,{recovery:true});res.set('X-Job-SHA256',r.sha256).set('Content-Disposition','attachment; filename="software-postcheck-'+req.params.id+'.json"').type('application/json').send(r.bytes)}));
 const agent=fn=>async(req,res)=>{try{const token=req.headers['x-device-token'],d=req.device;if(req.authType!=='agent'||!d?.tenant_id||typeof token!=='string'||!/^itk_dev_[a-f0-9]{48}$/.test(token)||digest(token)!==d.device_token_hash)fail('ENROLLED_DEVICE_TOKEN_REQUIRED',403);res.set('Cache-Control','no-store');await fn(req,res,d,digest(token))}catch(e){res.status(e.httpStatus||503).json({error:e.httpStatus?e.message:'SOFTWARE_DEPLOYMENT_UNAVAILABLE'})}};
 app.post('/api/v1/agent/software-jobs/:id/claim',agentLimiter,agent(async(req,res,d,hash)=>{keys(req.body,['device_id','job_sha256']);if(req.body.device_id!==d.id)fail('DEVICE_OWNERSHIP_MISMATCH',403);res.json(await store.claim(d.tenant_id,req.params.id,d.id,hash,req.body.job_sha256))}));
 app.post('/api/v1/agent/software-jobs/:id/receipt',agentLimiter,agent(async(req,res,d,hash)=>res.json(await store.receipt(d.tenant_id,req.params.id,d.id,hash,req.body))));
 registerDeploymentRecoveryRoutes({app,db,base,wrap,agent,agentLimiter});
 return store;
}
