import {it,expect,afterEach} from 'vitest';
import {resolveAgentOrigin} from '../../agent-origin.js';
const keys=['NODE_ENV','LOCAL_PORTAL_SETUP','SERVER_HOST','LOCAL_LAB_AGENT_ORIGIN'];const old=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
afterEach(()=>{for(const k of keys)if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k]});
it('permits explicitly enabled loopback TLS lab and rejects external caller/forged headers',()=>{Object.assign(process.env,{NODE_ENV:'development',LOCAL_PORTAL_SETUP:'enabled',SERVER_HOST:'127.0.0.1',LOCAL_LAB_AGENT_ORIGIN:'https://127.0.0.1:3443'});expect(resolveAgentOrigin({socket:{remoteAddress:'127.0.0.1'},headers:{host:'evil.example'}})).toEqual({host:'127.0.0.1:3443',protocol:'https'});expect(resolveAgentOrigin({socket:{remoteAddress:'192.168.1.20'},headers:{host:'127.0.0.1'}})).toBeNull();process.env.LOCAL_LAB_AGENT_ORIGIN='http://127.0.0.1:3443';expect(resolveAgentOrigin({socket:{remoteAddress:'127.0.0.1'}})).toBeNull()});
