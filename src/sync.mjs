import {mergePlanners} from './planner-merge.mjs';

const copy = x => x == null ? x : JSON.parse(JSON.stringify(x));
const canonical = x => Array.isArray(x) ? '['+x.map(canonical).join(',')+']'
  : x && typeof x === 'object' ? '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}' : JSON.stringify(x);
export const same = (a,b) => canonical(a) === canonical(b);
export const PROJECT_URL = 'https://adgvqfterdufjypnwjxq.supabase.co';

export function validatePlanner(p) {
  if (!p || !/^\d{4}-\d{2}-\d{2}$/.test(p.week) ||
      !['me','partner'].every(k=>p.contacts?.[k] && typeof p.contacts[k].name==='string' && typeof p.contacts[k].phone==='string') ||
      !Array.isArray(p.days) || p.days.length!==7 || !p.days.every(d=>Array.isArray(d)&&d.length<=12) ||
      !Array.isArray(p.archive) || !Array.isArray(p.projects) || !p.projects.every(v=>typeof v==='string'))
    throw Error('Invalid planner');
  const ids=new Set();
  for (const item of [...p.days.flat(),...p.archive]) {
    if (!item || typeof item.id!=='string' || !item.id || ids.has(item.id) ||
        typeof item.text!=='string' || typeof item.time!=='string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(item.time)) throw Error('Invalid entry');
    ids.add(item.id);
  }
  if (!p.archive.every(i=>Number.isInteger(i.day)&&i.day>=0&&i.day<7)) throw Error('Invalid archive');
  return p;
}

// The caller supplies headers from its existing service session. No credentials are persisted.
export class SupabaseStore {
  constructor({headers,fetchImpl=globalThis.fetch,url=PROJECT_URL}) {
    if(typeof headers!=='function') throw Error('A session header provider is required');
    this.headers=headers; this.fetch=fetchImpl; this.url=url;
  }
  async request(method,query,body) {
    const headers=new Headers(await this.headers());
    headers.set('Content-Type','application/json');
    headers.set('Prefer','return=representation');
    const res=await this.fetch(this.url+'/rest/v1/my_day_sync?'+new URLSearchParams(query),{
      method,headers,...(body===undefined?{}:{body:JSON.stringify(body)})
    });
    if (res.status===409 && method==='POST') return null;
    if (!res.ok) throw Error('Sync service returned HTTP '+res.status);
    return await res.json();
  }
  async read(user) {
    const rows=await this.request('GET',{user_id:'eq.'+user,select:'user_id,revision,devices,planner'});
    return rows[0]??null;
  }
  async create(user,device,planner) {
    const rows=await this.request('POST',{}, {user_id:user,revision:1,devices:[device],planner});
    return rows?.[0]??null;
  }
  async swap(user,revision,devices,planner) {
    const rows=await this.request('PATCH',{user_id:'eq.'+user,revision:'eq.'+revision},
      {revision:revision+1,devices,planner});
    return rows[0]??null;
  }
}

// Storage implements getItem/setItem/removeItem. The app's write callback must be synchronous.
export class SyncEngine {
  constructor({store,storage,userId,deviceId,readLocal,writeLocal,canApply=()=>true,onStatus=()=>{}}) {
    if(!userId||!deviceId) throw Error('User and device are required');
    Object.assign(this,{store,storage,userId,deviceId,readLocal,writeLocal,canApply,onStatus});
    this.key='my-day-sync-state-v1:'+userId+':'+deviceId;
    this.busy=false; this.resolution=null; this.stopped=false;
  }
  load() { const raw=this.storage.getItem(this.key); return raw?JSON.parse(raw):null; }
  save(value) { this.storage.setItem(this.key,JSON.stringify(value)); }
  stop() { this.stopped=true; }
  async releaseDevice() {
    this.stop();
    for(let i=0;i<6;i++) {
      const row=await this.store.read(this.userId);
      if(!row || !row.devices.includes(this.deviceId)) return;
      const result=await this.store.swap(this.userId,row.revision,row.devices.filter(d=>d!==this.deviceId),row.planner);
      if(result) return;
    }
    throw Error('Could not release device. Try again.');
  }
  resolve(choice) {
    if(!this.pending || !['local','remote'].includes(choice)) throw Error('No conflict to resolve');
    this.resolution={revision:this.pending.revision,local:copy(this.pending.local),choice};
  }
  async run() {
    if(this.busy) return;
    this.busy=true;
    try {
      for(let attempt=0;attempt<6;attempt++) {
        if(this.stopped) return;
        let row=await this.store.read(this.userId);
        if(this.stopped) return;
        if(!row) {
          const local=copy(validatePlanner(this.readLocal()));
          row=await this.store.create(this.userId,this.deviceId,local);
          if(this.stopped) return;
          if(!row) continue;
        }
        validatePlanner(row.planner);
        if(!Array.isArray(row.devices)||row.devices.length>2) throw Error('Invalid device list');
        if(!row.devices.includes(this.deviceId)) {
          if(row.devices.length>=2) {this.onStatus({kind:'full'});return;}
          row=await this.store.swap(this.userId,row.revision,[...row.devices,this.deviceId],row.planner);
          if(this.stopped) return;
          if(!row) continue;
        }
        const local=copy(validatePlanner(this.readLocal()));
        const base=this.load();
        let target;
        if(this.resolution && this.resolution.revision===row.revision && same(this.resolution.local,local)) {
          target=this.resolution.choice==='local'?local:copy(row.planner);
        } else if(same(local,row.planner)) target=local;
        else if(!base) {
          this.pending={revision:row.revision,local,remote:copy(row.planner),conflicts:[{path:'initial connection'}]};
          this.onStatus({kind:'conflict',...this.pending});return;
        } else {
          const result=mergePlanners(base,local,row.planner);
          if(result.conflicts.length) {
            this.pending={revision:row.revision,local,remote:copy(row.planner),conflicts:result.conflicts};
            this.onStatus({kind:'conflict',...this.pending});return;
          }
          target=validatePlanner(result.planner);
        }
        if(!same(target,row.planner)) {
          const updated=await this.store.swap(this.userId,row.revision,row.devices,target);
          if(this.stopped) return;
          if(!updated) continue;
        }
        // Edits made during the request remain local. Reconcile them on the next pass.
        if(!same(this.readLocal(),local) || !this.canApply()) {
          this.save(local);
          this.resolution=null;this.pending=null;
          continue;
        }
        if(!same(local,target)) this.writeLocal(copy(target));
        this.save(target);
        this.resolution=null;this.pending=null;
        this.onStatus({kind:'synced'});return;
      }
      this.onStatus({kind:'retry'});
    } catch(error) {
      if(!this.stopped) this.onStatus({kind:'error',message:error.message});
    } finally { this.busy=false; }
  }
}
