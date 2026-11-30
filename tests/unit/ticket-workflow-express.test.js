// Actual Express routes; execute only within the complete repository Vitest environment.
import {beforeAll,expect,it} from 'vitest';
import request from 'supertest';
import {app} from '../../server.js';
let admin,monitor;
beforeAll(async()=>{
 for(const [username,password,save] of [['admin','Admin123!',v=>admin=v],['sec_monitor','Monitor123!',v=>monitor=v]]){
  const r=await request(app).post('/api/v1/auth/login').send({username,password});expect(r.status).toBe(200);save(r.body.token);
 }
});
const call=(method,path,token=admin)=>request(app)[method](path).set('Authorization','Bearer '+token);
it('creates, lists, reads, transitions and reopens a local ticket through real routes',async()=>{
 const created=await call('post','/api/v1/tickets').send({title:'MC03 workflow fixture',severity:'HIGH'});expect(created.status).toBe(200);const id=created.body.ticket.id;expect(created.body.ticket.status).toBe('Open');
 const page=await call('get','/api/tickets/list').query({q:'MC03 workflow fixture',envelope:'true'});expect(page.status).toBe(200);expect(page.body.items.some(t=>t.id===id)).toBe(true);
 expect((await call('get','/api/tickets/'+id)).body.allowed_transitions).toContain('In Progress');
 for(const [expected_status,status] of [['Open','In Progress'],['In Progress','Resolved'],['Resolved','Closed'],['Closed','Open']]){
  const changed=await call('patch','/api/v1/tickets/'+id+'/status').send({expected_status,status});expect(changed.status).toBe(200);expect(changed.body.new_status).toBe(status);
 }
 const conflict=await call('patch','/api/tickets/'+id+'/status').send({expected_status:'Resolved',status:'Closed'});expect(conflict.status).toBe(409);
});
it('denies monitoring ticket creation and state changes',async()=>{
 expect((await call('post','/api/tickets/create',monitor).send({title:'must not create'})).status).toBe(403);
 expect((await call('patch','/api/v1/tickets/nonexistent/status',monitor).send({expected_status:'Open',status:'Closed'})).status).toBe(403);
});
it('preserves legacy array response, bounded filtering and CSV formula fencing',async()=>{
 const c=await call('post','/api/v1/tickets').send({title:'=1+1 MC03 fixture'});expect(c.status).toBe(200);
 const list=await call('get','/api/v1/tickets').query({limit:1});expect(list.status).toBe(200);expect(Array.isArray(list.body)).toBe(true);expect(list.headers['x-limit']).toBe('1');
 const csv=await call('get','/api/tickets/export').query({q:'MC03 fixture'});expect(csv.status).toBe(200);expect(csv.headers['content-type']).toContain('text/csv');expect(csv.text).toContain("'=1+1 MC03 fixture");
});
it('invalid creation or oversized description never returns success',async()=>{
 expect((await call('post','/api/v1/tickets').send({title:'test',description:'x'.repeat(4001)})).status).toBe(400);
 expect((await call('post','/api/v1/tickets').send({title:'test',tenant_id:'foreign'})).status).toBe(400);
});

it('persists private descriptions and idempotent technician notes without including them in lists',async()=>{
 const c=await call('post','/api/v1/tickets').send({title:'MC11 private context',description:'line one\nline two'});expect(c.status).toBe(200);const id=c.body.ticket.id,path='/api/v1/tickets/'+id;
 expect((await call('get',path)).body.description).toBe('line one\nline two');expect((await call('get',path,monitor)).body).not.toHaveProperty('description');
 const note={note_id:crypto.randomUUID(),body:'diagnosis detail'};expect((await call('post',path+'/notes').send(note)).status).toBe(201);expect((await call('post',path+'/notes').send(note)).status).toBe(200);expect((await call('get',path+'/notes')).body.items).toHaveLength(1);expect((await call('get',path+'/notes',monitor)).status).toBe(403);
 const page=await call('get','/api/v1/tickets').query({q:'MC11 private context'});expect(page.body.find(t=>t.id===id)).not.toHaveProperty('description');
});
