import {expect,it} from 'vitest';
import request from 'supertest';
import {app} from '../../server.js';

it('returns a bounded JSON parser error without stack paths or request content',async()=>{
  const response=await request(app).post('/api/v1/tickets').set('Content-Type','application/json').send('{"private_input":');
  expect(response.status).toBe(400);
  expect(response.body).toEqual({error:'INVALID_JSON'});
  expect(response.text).not.toMatch(/private_input|node_modules|SyntaxError|\.js:\d/);
});

it('refuses oversized JSON without falling through to an HTML stack response',async()=>{
  const response=await request(app).post('/api/v1/tickets').send({value:'x'.repeat(10*1024*1024)});
  expect(response.status).toBe(413);
  expect(response.body).toEqual({error:'PAYLOAD_TOO_LARGE'});
});

it('keeps portal inline controls usable while limiting resource origins',async()=>{
  const response=await request(app).get('/');
  expect(response.status).toBe(200);
  expect(response.headers['x-content-type-options']).toBe('nosniff');
  const csp=response.headers['content-security-policy'];
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("connect-src 'self'");
  expect(csp).toContain("script-src-attr 'unsafe-inline'");
  expect(csp).toContain("object-src 'none'");
  expect(csp).not.toContain('upgrade-insecure-requests');
});
