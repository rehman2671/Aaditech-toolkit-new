import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {LICENSE_EVIDENCE_SQL} from '../license-evidence.js';
function fixture(){const db=new DatabaseSync(':memory:');db.exec(`CREATE TABLE devices(id TEXT PRIMARY KEY,tenant_id TEXT,hostname TEXT,agent_token_revoked INTEGER);CREATE TABLE events(id INTEGER PRIMARY KEY,tenant_id TEXT,device_id TEXT,kind TEXT,sanitized INTEGER,payload TEXT,captured_at TEXT);INSERT INTO devices VALUES ('d1','a','PC1',0),('d2','a','PC2',1),('d3','a','PC3',0),('d4','b','PC4',0);INSERT INTO events VALUES (1,'a','d1','licenses',1,'old','2026-01-01'),(2,'a','d1','licenses',1,'new','2026-01-02'),(3,'a','d1','licenses',1,'tie','2026-01-02'),(4,'b','d1','licenses',1,'foreign','2026-01-03'),(5,'a','d1','software',1,'wrong kind','2026-01-04'),(6,'a','d2','licenses',1,'revoked','2026-01-05'),(7,'b','d4','licenses',1,'other','2026-01-06'),(8,NULL,'d3','licenses',1,'unowned','2026-01-07');`);return db;}
for(const [name,args,check] of [
 ['tenant isolation',['a',10,0],r=>assert.deepEqual(r.map(x=>x.device_id),['d1','d2','d3'])],
 ['deterministic latest report and foreign/kind exclusion',['a',10,0],r=>{assert.equal(r[0].event_id,3);assert.equal(r[0].payload,'tie')}],
 ['null owned row cannot surface',['a',10,0],r=>assert.equal(r[2].event_id,null)],
 ['preserve revoked flag',['a',10,0],r=>assert.equal(r[1].agent_token_revoked,1)],
 ['other tenant',['b',10,0],r=>assert.equal(r[0].payload,'other')],
 ['offset',['a',1,1],r=>assert.deepEqual(r.map(x=>x.device_id),['d2'])],
 ['unrecognized tenant',['other',10,0],r=>assert.equal(r.length,0)],
 ['empty page',['a',10,3],r=>assert.equal(r.length,0)]
])test(name,()=>{const db=fixture();try{check(db.prepare(LICENSE_EVIDENCE_SQL).all(...args))}finally{db.close()}});
