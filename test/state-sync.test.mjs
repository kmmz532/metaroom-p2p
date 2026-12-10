import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
async function load(name){const s=await readFile(new URL('../src/'+name+'.js',import.meta.url),'utf8');return import('data:text/javascript;base64,'+Buffer.from(s).toString('base64'));}
const {StateSync}=await load('state-sync');
const {SharedLocks}=await load('shared-locks');
function pair(){
 let h=0,g=0,allowed=true;
 const c={peer:'guest'};
 const host=new StateSync({isHost:()=>true,isConnected:()=>true,authorize:()=>allowed,broadcast:m=>guest.receive(m,'host'),send:(_,m)=>guest.receive(m,'host')});
 const guest=new StateSync({isHost:()=>false,isConnected:()=>true,broadcast:m=>host.receive(m,'guest',c),send:()=>{}});
 const field=(read,apply)=>({read,apply,validate:Number.isInteger});
 host.register('x',field(()=>h,v=>h=v));guest.register('x',field(()=>g,v=>g=v));
 host.initial(c);
 return {host,guest,c,setHost:v=>h=v,setGuest:v=>g=v,values:()=>[h,g],deny:()=>allowed=false};
}
test('host snapshot and guest transaction',async()=>{const p=pair();p.setHost(2);p.host.tick();assert.deepEqual(p.values(),[2,2]);p.setGuest(3);p.guest.tick();assert.equal(await p.guest.settled('x'),true);assert.deepEqual(p.values(),[3,3]);});
test('unauthorized update rolls back',async()=>{const p=pair();p.deny();p.setGuest(5);p.guest.tick();assert.equal(await p.guest.settled('x'),false);assert.deepEqual(p.values(),[0,0]);});
test('stale revision rejected',()=>{const p=pair();p.setHost(1);p.host.tick();p.host.receive({type:'sync-request',key:'x',value:9,revision:0,tx:1},'guest',p.c);assert.deepEqual(p.values(),[1,1]);});
test('reconnection snapshot restores host state',()=>{const p=pair();p.guest.reset();p.setHost(7);p.host.initial(p.c);assert.deepEqual(p.values(),[7,7]);});
test('exclusive locks and disconnect cleanup',async()=>{const l=new SharedLocks({broadcast:()=>{},sendHost:()=>{},isHost:()=>true,self:()=> 'host'});assert.equal(await l.acquire('room.8.pc'),true);assert.equal(l.request('room.8.pc','guest'),false);l.release('room.8.pc');assert.equal(l.request('room.8.pc','guest'),true);l.drop('guest');assert.equal(l.owner('room.8.pc'),null);});
test('lease expiration and invalid keys',async()=>{const l=new SharedLocks({broadcast:()=>{},sendHost:()=>{},isHost:()=>true,self:()=> 'host'});assert.equal(await l.acquire('INVALID!'),false);await l.acquire('x');l.locks.get('x').until=0;l.tick();assert.equal(l.owner('x'),null);});
