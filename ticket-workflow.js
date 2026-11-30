import {randomUUID} from 'node:crypto';

export const TICKET_STATES=Object.freeze(['Open','In Progress','Resolved','Closed']);
export const TICKET_SEVERITIES=Object.freeze(['Low','Medium','High','Critical']);
const graph=Object.freeze({'Open':['In Progress','Closed'],'In Progress':['Open','Resolved'],'Resolved':['In Progress','Closed'],'Closed':['Open']});
const fields='id,tenant_id,`system`,title,status,severity,agent,created_at,updated_at';
const privateFields=fields+',description';
// Keep free-text support details out of list, CSV and report projections.
export function ticketText(v,max=4000){if(typeof v!=='string'||v.length>max||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(v))bad('INVALID_TICKET_TEXT');return v.replace(/\r\n?/g,'\n').trim();}
const validTenant=v=>typeof v==='string'&&v.length>0&&v.length<=36&&v.trim()===v;
const validId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(v);
const clean=(v,max)=>typeof v==='string'&&v.trim().length>0&&v.trim().length<=max&&!/[\u0000-\u001f\u007f]/u.test(v);
const own=(v,k)=>Object.prototype.hasOwnProperty.call(v,k);
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const bad=(code='INVALID_TICKET_REQUEST')=>{throw Object.assign(new Error(code),{httpStatus:400})};
const unavailable=()=>{throw Object.assign(new Error('TICKET_DATABASE_UNCONFIRMED'),{httpStatus:503})};
const scope=t=>{if(!validTenant(t))throw Object.assign(new Error('TENANT_REQUIRED'),{httpStatus:403});return t};
const idOf=v=>{if(!validId(v))bad('INVALID_TICKET_ID');return v};
export function ticketNextStates(status){return [...(own(graph,status)?graph[status]:[])]}
export function parseTicketPage(query={}){
 if(!plain(query))bad();
 const integer=(v,d,max,min)=>{if(v===undefined)return d;if(typeof v!=='string'||!/^(0|[1-9][0-9]*)$/.test(v))bad('INVALID_TICKET_PAGINATION');const n=Number(v);if(!Number.isSafeInteger(n)||n<min||n>max)bad('INVALID_TICKET_PAGINATION');return n};
 const limit=integer(query.limit,50,500,1),offset=integer(query.offset,0,100000,0);
 const status=query.status===undefined||query.status===''?null:query.status;
 const severity=query.severity===undefined||query.severity===''?null:query.severity;
 const q=query.q===undefined?'':query.q;
 if(status!==null&&!TICKET_STATES.includes(status)||severity!==null&&!TICKET_SEVERITIES.includes(severity)||typeof q!=='string'||q.length>120||/[\u0000-\u001f\u007f]/u.test(q))bad('INVALID_TICKET_FILTER');
 return {limit,offset,status,severity,q:q.trim()};
}
export function validateTicketCreate(body){
 if(!plain(body)||Object.keys(body).some(k=>!['title','agent','severity','description'].includes(k))||!clean(body.title,255))bad();
 const description=body.description===undefined?'':ticketText(body.description);
 const agent=body.agent===undefined?'':body.agent;
 if(typeof agent!=='string'||(agent!==''&&!clean(agent,128)))bad('INVALID_TICKET_AGENT');
 const severity=body.severity===undefined?'Medium':typeof body.severity==='string'?TICKET_SEVERITIES.find(x=>x.toLowerCase()===body.severity.toLowerCase()):undefined;
 if(!TICKET_SEVERITIES.includes(severity))bad('INVALID_TICKET_SEVERITY');
 return {title:body.title.trim(),agent:agent.trim(),severity,description};
}
export function validateTicketChange(body){
 if(!plain(body)||Object.keys(body).some(k=>!['expected_status','status'].includes(k))||!TICKET_STATES.includes(body.expected_status)||!TICKET_STATES.includes(body.status)||!ticketNextStates(body.expected_status).includes(body.status))bad('INVALID_TICKET_TRANSITION');
 return {expected_status:body.expected_status,status:body.status};
}
export function publicTicket(row,tenant){
 if(!plain(row)||row.tenant_id!==tenant||!validId(row.id)||typeof row.title!=='string')unavailable();
 return {id:row.id,tenant_id:tenant,system:row.system??null,title:row.title,status:row.status??null,severity:row.severity??null,agent:row.agent??null,created_at:row.created_at??null,updated_at:row.updated_at??null,allowed_transitions:row.system==='internal'?ticketNextStates(row.status):[],external_sync:'NOT_CONNECTED'};
}
export function ticketPageSql(tenant,page){
 scope(tenant);const p=parseTicketPage({limit:String(page.limit),offset:String(page.offset),status:page.status??'',severity:page.severity??'',q:page.q});
 const clauses=['tenant_id = ?'],args=[tenant];
 if(p.status){clauses.push('status = ?');args.push(p.status)}
 if(p.severity){clauses.push('severity = ?');args.push(p.severity)}
 if(p.q){const term='%'+p.q.replace(/[!%_]/g,x=>'!'+x)+'%';clauses.push("(id LIKE ? ESCAPE '!' OR title LIKE ? ESCAPE '!' OR agent LIKE ? ESCAPE '!')");args.push(term,term,term)}
 const where=' FROM tickets WHERE '+clauses.join(' AND ');
 return {count:['SELECT COUNT(*) AS total'+where,[...args]],list:['SELECT '+fields+where+' ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?',[...args,p.limit,p.offset]]};
}
export const TICKET_DETAIL_SQL='SELECT '+privateFields+' FROM tickets WHERE tenant_id = ? AND id = ? LIMIT 1';
export const TICKET_INSERT_SQL="INSERT INTO tickets (id,tenant_id,`system`,title,status,severity,agent,description,created_at) VALUES (?,?,'internal',?,'Open',?,?,?,NOW(3))";
export const TICKET_TRANSITION_SQL="UPDATE tickets SET status = ?, updated_at = NOW(3) WHERE tenant_id = ? AND id = ? AND `system` = 'internal' AND status = ?";
export const TICKET_NOTE_INSERT_SQL="INSERT INTO ticket_notes (note_id,tenant_id,ticket_id,actor_user_id,body) SELECT ?,tenant_id,id,?,? FROM tickets WHERE tenant_id=? AND id=? AND `system`='internal'";
const noteFields='n.note_id,n.tenant_id,n.ticket_id,n.actor_user_id,n.body,n.created_at';
const noteScope=" FROM ticket_notes n JOIN tickets t ON t.id=n.ticket_id AND t.tenant_id=n.tenant_id WHERE n.tenant_id=? AND n.ticket_id=? AND t.system='internal'";
export const TICKET_NOTE_DETAIL_SQL='SELECT '+noteFields+noteScope+' AND n.note_id=?';
export const TICKET_NOTE_PAGE_SQL='SELECT '+noteFields+noteScope+' ORDER BY n.created_at DESC,n.note_id DESC LIMIT ? OFFSET ?';
const noteId=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const actorId=v=>{const n=typeof v==='string'&&/^[1-9][0-9]{0,9}$/.test(v)?Number(v):v;if(!Number.isInteger(n)||n<1||n>2147483647)throw Object.assign(Error('TICKET_ACTOR_REQUIRED'),{httpStatus:403});return n;};
export function parseTicketNotePage(q={}){if(!plain(q)||Object.keys(q).some(k=>!['limit','offset'].includes(k)))bad();const p=parseTicketPage(q);if(p.limit>50)bad('INVALID_TICKET_PAGINATION');return {limit:p.limit,offset:p.offset};}
export function validateTicketNote(input){if(!plain(input)||Object.keys(input).some(k=>!['note_id','body'].includes(k))||!noteId(input.note_id))bad('INVALID_TICKET_NOTE');const body=ticketText(input.body);if(!body)bad('INVALID_TICKET_NOTE');return {note_id:input.note_id,body};}
function publicNote(r,tenant,id){if(!plain(r)||r.tenant_id!==tenant||r.ticket_id!==id||!noteId(r.note_id)||!Number.isInteger(r.actor_user_id)||r.actor_user_id<1||typeof r.body!=='string'||!r.body.trim()||r.body.length>4000||r.created_at==null)unavailable();return {note_id:r.note_id,actor_user_id:r.actor_user_id,body:r.body,created_at:r.created_at};}
function affected(result){if(!plain(result)||![0,1].includes(result.affectedRows))unavailable();return result.affectedRows}
export function createTicketStore(query){
 const detail=async(tenant,id)=>{const rows=await query(TICKET_DETAIL_SQL,[scope(tenant),idOf(id)]);if(!Array.isArray(rows)||rows.length>1)unavailable();if(!rows.length)return null;const r=rows[0];const out=publicTicket(r,tenant);if(r.description!=null&&(typeof r.description!=='string'||r.description.length>4000))unavailable();return {...out,description:r.system==='internal'?r.description??null:null}};
 return {
  async page(tenant,page){const sql=ticketPageSql(tenant,page);const counts=await query(...sql.count);if(!Array.isArray(counts)||counts.length!==1)unavailable();const raw=counts[0]?.total;const total=typeof raw==='number'?raw:typeof raw==='string'&&/^(0|[1-9][0-9]*)$/.test(raw)?Number(raw):NaN;if(!Number.isSafeInteger(total)||total<0)unavailable();const rows=await query(...sql.list);if(!Array.isArray(rows)||rows.length>page.limit)unavailable();return {items:rows.map(r=>publicTicket(r,tenant)),pagination:{total,limit:page.limit,offset:page.offset,has_more:page.offset+page.limit<total}}},
  detail,
  async notes(tenant,id,page){scope(tenant);idOf(id);const p=parseTicketNotePage({limit:String(page.limit),offset:String(page.offset)});const ticket=await detail(tenant,id);if(!ticket||ticket.system!=='internal')return null;const rows=await query(TICKET_NOTE_PAGE_SQL,[tenant,id,p.limit+1,p.offset]);if(!Array.isArray(rows)||rows.length>p.limit+1)unavailable();return {items:rows.slice(0,p.limit).map(r=>publicNote(r,tenant,id)),next_offset:rows.length>p.limit?p.offset+p.limit:null};},
  async addNote(tenant,id,actor,input){scope(tenant);idOf(id);actor=actorId(actor);const n=validateTicketNote(input);const ticket=await detail(tenant,id);if(!ticket||ticket.system!=='internal')return {status:'NOT_FOUND'};
   const read=async()=>{const rows=await query(TICKET_NOTE_DETAIL_SQL,[tenant,id,n.note_id]);if(!Array.isArray(rows)||rows.length>1)unavailable();return rows.length?publicNote(rows[0],tenant,id):null;};
   const same=r=>r&&r.actor_user_id===actor&&r.body===n.body;
   const old=await read();if(old)return same(old)?{status:'EXISTING',note:old}:{status:'CONFLICT'};
   try{if(affected(await query(TICKET_NOTE_INSERT_SQL,[n.note_id,actor,n.body,tenant,id]))!==1)return {status:'NOT_FOUND'};}catch(e){if(e?.code!=='ER_DUP_ENTRY')throw e;const retry=await read();return same(retry)?{status:'EXISTING',note:retry}:{status:'CONFLICT'};}
   const saved=await read();if(!same(saved))unavailable();return {status:'CREATED',note:saved};},
  async create(tenant,input,project){scope(tenant);const record=validateTicketCreate(input);if(typeof project!=='string'||!/^[A-Za-z0-9_-]{1,40}$/.test(project))bad('INVALID_TICKET_PROJECT');const id=project.slice(0,27)+'-'+randomUUID();if(affected(await query(TICKET_INSERT_SQL,[id,tenant,record.title,record.severity,record.agent||null,record.description||null]))!==1)unavailable();const row=await detail(tenant,id);if(!row||row.system!=='internal'||row.title!==record.title||row.severity!==record.severity||row.status!=='Open'||row.description!==(record.description||null))unavailable();return row},
  async transition(tenant,id,input){scope(tenant);idOf(id);const change=validateTicketChange(input);const prior=await detail(tenant,id);if(!prior)return {status:'NOT_FOUND'};if(prior.system!=='internal'||prior.status!==change.expected_status)return {status:'CONFLICT'};const result=affected(await query(TICKET_TRANSITION_SQL,[change.status,tenant,id,change.expected_status]));if(result===0)return {status:'CONFLICT'};return {status:'UPDATED',id,previous_status:change.expected_status,new_status:change.status}}
 };
}
// Existing list response remains an array unless the caller asks for an envelope.
export function registerTicketWorkflowRoutes(app,db,{requireRole,csvRow,logAudit,belongsToCurrentTenant,validateCreate}){
 const canWrite=requireRole(['SUPER_ADMIN','OPERATOR']);
 const run=fn=>async(req,res)=>{res.setHeader('Cache-Control','no-store');try{await fn(req,res,scope(req.user?.tenant_id))}catch(error){const status=[400,403,503].includes(error?.httpStatus)?error.httpStatus:503;return res.status(status).json({error:status===503?'TICKET_DATABASE_UNCONFIRMED':error.message})}};
 app.get(['/api/v1/tickets','/api/v1/tickets/list','/api/tickets/list'],run(async(req,res,tenant)=>{const page=parseTicketPage(req.query),r=await db.getLocalTicketPage(tenant,page);res.setHeader('X-Total-Count',r.pagination.total);res.setHeader('X-Limit',page.limit);res.setHeader('X-Offset',page.offset);res.setHeader('X-Has-More',String(r.pagination.has_more));return res.json(req.query.envelope==='true'||req.query.format==='envelope'?r:r.items)}));
 app.post(['/api/v1/tickets','/api/v1/tickets/create','/api/tickets/create'],canWrite,validateCreate,run(async(req,res,tenant)=>{const body=validateTicketCreate(req.body);if(body.agent){const target=await db.getDeviceByHostname(body.agent);if(!belongsToCurrentTenant(req.user,target))return res.status(404).json({error:'TICKET_AGENT_NOT_FOUND'});body.agent=target.hostname}const cfg=await db.getTenantTicketConfig(tenant);const ticket=await db.createLocalTicket(tenant,body,cfg.project||'ITSUP');logAudit(req.user,'TICKET_CREATED','Ticket:'+ticket.id,{severity:ticket.severity},req);return res.json({ok:true,ticket,external_sync:'NOT_CONNECTED'})}));
 app.get(['/api/v1/tickets/export','/api/tickets/export'],run(async(req,res,tenant)=>{const page=parseTicketPage({...req.query,limit:'500',offset:'0'});const r=await db.getLocalTicketPage(tenant,page);if(r.pagination.has_more||r.pagination.total>500)return res.status(400).json({error:'TICKET_EXPORT_LIMIT',detail:'Narrow the filters to at most 500 tickets.'});let csv='Ticket ID,System,Title,Agent,Severity,Status,Created At,Updated At\n';for(const t of r.items)csv+=csvRow([t.id,t.system,t.title,t.agent,t.severity,t.status,t.created_at,t.updated_at]);res.setHeader('Content-Type','text/csv');res.setHeader('Content-Disposition','attachment; filename="local_tickets.csv"');return res.send(csv)}));
 app.get(['/api/v1/tickets/:id/notes','/api/tickets/:id/notes'],canWrite,run(async(req,res,tenant)=>{const r=await db.getLocalTicketNotes(tenant,idOf(req.params.id),parseTicketNotePage(req.query));return r?res.json(r):res.status(404).json({error:'TICKET_NOT_FOUND'})}));
 app.post(['/api/v1/tickets/:id/notes','/api/tickets/:id/notes'],canWrite,run(async(req,res,tenant)=>{const id=idOf(req.params.id),r=await db.addLocalTicketNote(tenant,id,req.user?.id,validateTicketNote(req.body));if(r.status==='NOT_FOUND')return res.status(404).json({error:'TICKET_NOT_FOUND'});if(r.status==='CONFLICT')return res.status(409).json({error:'TICKET_NOTE_CONFLICT'});if(!['CREATED','EXISTING'].includes(r.status))unavailable();if(r.status==='CREATED')logAudit(req.user,'TICKET_NOTE_CREATED','Ticket:'+id,{note_id:r.note.note_id},req);return res.status(r.status==='CREATED'?201:200).json({ok:true,note:r.note})}));
 app.get(['/api/v1/tickets/:id','/api/tickets/:id'],run(async(req,res,tenant)=>{const t=await db.getLocalTicket(tenant,idOf(req.params.id));if(!t)return res.status(404).json({error:'TICKET_NOT_FOUND'});const {description,...summary}=t;return res.json(['SUPER_ADMIN','OPERATOR'].includes(req.user?.role)?t:summary)}));
 app.patch(['/api/v1/tickets/:id/status','/api/tickets/:id/status'],canWrite,run(async(req,res,tenant)=>{const id=idOf(req.params.id),change=validateTicketChange(req.body),r=await db.changeLocalTicketStatus(tenant,id,change);if(r.status==='NOT_FOUND')return res.status(404).json({error:'TICKET_NOT_FOUND'});if(r.status==='CONFLICT')return res.status(409).json({error:'TICKET_STATE_CONFLICT'});if(r.status!=='UPDATED')unavailable();logAudit(req.user,'TICKET_STATUS_CHANGED','Ticket:'+id,{previous_status:r.previous_status,new_status:r.new_status},req);return res.json({ok:true,...r,external_sync:'NOT_CONNECTED'})}));
}

// Explicit isolated test emulator, never a production authority.
export function createTestTicketQuery(rows,notes=[]){return async(sql,args)=>{
 if(sql===TICKET_NOTE_INSERT_SQL){const [note_id,actor_user_id,body,tenant_id,ticket_id]=args;if(notes.some(n=>n.tenant_id===tenant_id&&n.ticket_id===ticket_id&&n.note_id===note_id))throw Object.assign(Error('Duplicate note'),{code:'ER_DUP_ENTRY'});if(!rows.some(t=>t.tenant_id===tenant_id&&t.id===ticket_id&&t.system==='internal'))return {affectedRows:0};notes.push({note_id,actor_user_id,body,tenant_id,ticket_id,created_at:new Date()});return {affectedRows:1};}
 if(sql===TICKET_NOTE_DETAIL_SQL||sql===TICKET_NOTE_PAGE_SQL){const [tenant,id]=args;if(!rows.some(t=>t.tenant_id===tenant&&t.id===id&&t.system==='internal'))return [];const found=notes.filter(n=>n.tenant_id===tenant&&n.ticket_id===id);return (sql===TICKET_NOTE_DETAIL_SQL?found.filter(n=>n.note_id===args[2]):found.sort((a,b)=>new Date(b.created_at)-new Date(a.created_at)||b.note_id.localeCompare(a.note_id)).slice(args[3],args[3]+args[2])).map(n=>({...n}));}

 if(sql===TICKET_DETAIL_SQL)return rows.filter(r=>r.tenant_id===args[0]&&r.id===args[1]).map(r=>({...r}));
 if(sql===TICKET_INSERT_SQL){const [id,tenant_id,title,severity,agent,description]=args;if(rows.some(r=>r.id===id))throw Error('Duplicate ticket');const now=new Date();rows.push({id,tenant_id,title,severity,agent,description,system:'internal',status:'Open',created_at:now,updated_at:now});return {affectedRows:1}}
 if(sql===TICKET_TRANSITION_SQL){const [status,tenant,id,expected]=args;const r=rows.find(r=>r.tenant_id===tenant&&r.id===id&&r.system==='internal'&&r.status===expected);if(!r)return {affectedRows:0};r.status=status;r.updated_at=new Date();return {affectedRows:1}}
 if(!sql.includes(' FROM tickets WHERE tenant_id = ?'))throw Error('Unexpected ticket fixture SQL');
 let i=1,filtered=rows.filter(r=>r.tenant_id===args[0]);
 if(sql.includes(' AND status = ?')){const s=args[i++];filtered=filtered.filter(r=>r.status===s)}
 if(sql.includes(' AND severity = ?')){const s=args[i++];filtered=filtered.filter(r=>r.severity===s)}
 if(sql.includes(' AND (id LIKE ?')){const q=args[i].slice(1,-1).replace(/!([!%_])/g,'$1').toLowerCase();i+=3;filtered=filtered.filter(r=>[r.id,r.title,r.agent].some(v=>String(v??'').toLowerCase().includes(q)))}
 if(sql.startsWith('SELECT COUNT(*)'))return [{total:filtered.length}];
 const [limit,offset]=args.slice(i);return filtered.slice().sort((a,b)=>new Date(b.created_at)-new Date(a.created_at)||String(b.id).localeCompare(String(a.id))).slice(offset,offset+limit).map(r=>({...r}));
}}
