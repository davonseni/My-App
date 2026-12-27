import test from 'node:test';
import assert from 'node:assert/strict';
import {SyncEngine,SupabaseStore,validatePlanner} from '../src/sync.mjs';
const clone=x=>x==null?x:JSON.parse(JSON.stringify(x));
const empty=()=>({week:'2026-12-21',contacts:{me:{name:'Me',phone:''},partner:{name:'Partner',phone:''}},days:Array.from({length:7},()=>[]),archive:[],projects:[]});
const item=id=>({id,time:'09:00',text:id});
class Storage {
  data=new Map();
  getItem(k){return this.data.get(k)??null}
  setItem(k,v){this.data.set(k,v)}
  removeItem(k){this.data.delete(k)}
}
class Store {
  rows=new Map();
  async read(u){return clone(this.rows.get(u)??null)}
  async create(u,d,p){if(this.rows.has(u))return null;const r={user_id:u,revision:1,devices:[d],planner:clone(p)};this.rows.set(u,r);return clone(r)}
  async swap(u,v,devices,p){const r=this.rows.get(u);if(!r||r.revision!==v)return null;const n={...r,revision:v+1,devices:clone(devices),planner:clone(p)};this.rows.set(u,n);return clone(n)}
}
function client(store,id,initial=empty(),userId='user'){
  const c={local:clone(initial),status:[],storage:new Storage()};
  c.engine=new SyncEngine({store,storage:c.storage,userId,deviceId:id,readLocal:()=>c.local,
    writeLocal:p=>{c.local=p},onStatus:s=>c.status.push(s)});
  c.run=()=>c.engine.run();return c;
}
test('two devices synchronize independent changes both ways',async()=>{
 const store=new Store(),a=client(store,'a'),b=client(store,'b');
 await a.run();await b.run();
 a.local.days[0].push(item('a'));b.local.days[1].push(item('b'));
 await a.run();await b.run();await a.run();
 assert.deepEqual(a.local,b.local);assert.equal(a.local.days[0][0].id,'a');assert.equal(a.local.days[1][0].id,'b');
});
test('third device is refused and users have separate rows',async()=>{
 const store=new Store(),a=client(store,'a'),b=client(store,'b'),c=client(store,'c'),other=client(store,'c',empty(),'other');
 await Promise.all([a.run(),b.run(),c.run()]);await other.run();
 assert.equal(store.rows.get('user').devices.length,2);
 assert.equal([a,b,c].filter(x=>x.status.at(-1).kind==='full').length,1);
 assert.equal(other.status.at(-1).kind,'synced');
});
test('first connection never overwrites a different local planner',async()=>{
 const store=new Store(),a=client(store,'a'),p=empty();p.projects=['local'];
 await a.run();const b=client(store,'b',p);await b.run();
 assert.equal(b.status.at(-1).kind,'conflict');assert.deepEqual(b.local,p);
 b.engine.resolve('remote');await b.run();assert.deepEqual(b.local,a.local);
});
test('same entry conflict is preserved until explicitly resolved',async()=>{
 const store=new Store(),p=empty();p.days[0]=[item('x')];
 const a=client(store,'a',p),b=client(store,'b',p);await a.run();await b.run();
 a.local.days[0][0].text='A';b.local.days[0][0].text='B';await a.run();await b.run();
 assert.equal(b.status.at(-1).kind,'conflict');assert.equal(b.local.days[0][0].text,'B');
 b.engine.resolve('local');await b.run();await a.run();assert.equal(a.local.days[0][0].text,'B');
});
test('a newer remote revision invalidates an earlier choice',async()=>{
 const store=new Store(),a=client(store,'a'),p=empty();p.projects=['local'];await a.run();
 const b=client(store,'b',p);await b.run();b.engine.resolve('local');
 a.local.projects=['remote'];await a.run();await b.run();
 assert.equal(b.status.at(-1).kind,'conflict');assert.deepEqual(store.rows.get('user').planner.projects,['remote']);
});
test('failed service leaves local data intact and retries later',async()=>{
 const store=new Store(),a=client(store,'a');await a.run();a.local.projects=['offline'];
 const read=store.read.bind(store);store.read=async()=>{throw Error('offline')};
 await a.run();assert.equal(a.status.at(-1).kind,'error');assert.deepEqual(a.local.projects,['offline']);
 store.read=read;await a.run();assert.deepEqual(store.rows.get('user').planner.projects,['offline']);
});
test('concurrent local edit during write is reconciled',async()=>{
 const store=new Store(),a=client(store,'a');await a.run();
 a.local.projects=['one'];const swap=store.swap.bind(store);let once=true;
 store.swap=async(...args)=>{const r=await swap(...args);if(once){once=false;a.local.days[2].push(item('late'))}return r};
 await a.run();assert.equal(a.local.days[2][0].id,'late');
 assert.equal(store.rows.get('user').planner.days[2][0].id,'late');
});
test('stopping during a read prevents subsequent writes',async()=>{
 const store=new Store(),a=client(store,'a');const read=store.read.bind(store);
 store.read=async u=>{a.engine.stop();return read(u)};await a.run();assert.equal(store.rows.size,0);
});
test('invalid remote data is never applied',async()=>{
 const store=new Store(),a=client(store,'a');await a.run();store.rows.get('user').planner.days[0]=[{}];
 await a.run();assert.equal(a.status.at(-1).kind,'error');assert.deepEqual(a.local,empty());
 assert.throws(()=>validatePlanner({...empty(),archive:[{}]}));
});
test('REST adapter uses revision filter and supplied headers',async()=>{
 const calls=[];const store=new SupabaseStore({headers:async()=>({'X-Test':'session'}),fetchImpl:async(url,options)=>{
  calls.push({url,options});return {ok:true,status:200,json:async()=>[]}
 }});
 assert.equal(await store.swap('user',4,['a'],empty()),null);
 assert.match(calls[0].url,/revision=eq.4/);assert.equal(calls[0].options.method,'PATCH');
 assert.equal(calls[0].options.headers.get('X-Test'),'session');
 assert.equal(JSON.parse(calls[0].options.body).revision,5);
});
test('release preserves planner and allows a replacement device',async()=>{
 const store=new Store(),a=client(store,'a'),b=client(store,'b'),c=client(store,'c');
 await a.run();await b.run();a.local.projects=['keep'];await a.run();
 await a.engine.releaseDevice();await c.run();
 assert.deepEqual(store.rows.get('user').devices,['b','c']);
 assert.equal(c.status.at(-1).kind,'conflict');
 c.engine.resolve('remote');await c.run();assert.deepEqual(c.local.projects,['keep']);
});
test('unrecognized planner fields survive independent edits',async()=>{
 const store=new Store(),p=empty();p.extra={version:1};
 const a=client(store,'a',p),b=client(store,'b',p);await a.run();await b.run();
 a.local.extra.version=2;b.local.projects=['project'];await a.run();await b.run();await a.run();
 assert.deepEqual(a.local.extra,{version:2});assert.deepEqual(a.local.projects,['project']);
});
