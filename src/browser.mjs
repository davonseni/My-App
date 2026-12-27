import {SyncEngine,SupabaseStore} from './sync.mjs';

const bridge=window.myDayBridge;
let engine=null, interval=null, debounce=null, status={kind:'disconnected'};
const panel=document.createElement('details');
panel.style.cssText='margin:12px;padding:12px;border:1px solid #888;border-radius:10px;background:Canvas;color:CanvasText';
const summary=document.createElement('summary');summary.textContent='My Day Sync preview';
const message=document.createElement('p');message.setAttribute('role','status');
const controls=document.createElement('div');
panel.append(summary,message,controls);document.body.prepend(panel);
function button(label,action) {
  const b=document.createElement('button');b.type='button';b.textContent=label;
  b.style.cssText='margin:4px;padding:8px';b.onclick=action;controls.append(b);
}
function show(s) {
  status=s;controls.replaceChildren();
  const labels={disconnected:'Waiting for an existing user session.',synced:'Both copies are up to date.',
    full:'Two devices are already linked. This device has not been linked.',
    retry:'Changes are still in progress. Sync will retry.',error:'Sync paused: '+(s.message||'Service unavailable'),
    conflict:'Copies differ. Review the conflict before choosing a version.'};
  message.textContent=labels[s.kind]||s.kind;
  if(s.kind==='conflict') {
    const details=document.createElement('pre');
    details.style.cssText='white-space:pre-wrap;max-height:220px;overflow:auto';
    details.textContent=s.conflicts.map(c=>c.path).join('\n');controls.append(details);
    for(const choice of ['local','remote']) button('Keep '+choice+' copy',()=>{
      if(!confirm('Use the '+choice+' copy for the entire planner? Export a backup first if you need both.')) return;
      engine.resolve(choice);schedule();
    });
    button('Download other copy',()=>{
      const blob=new Blob([JSON.stringify({format:'my-day-backup-v1',planner:s.remote},null,2)],{type:'application/json'});
      const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='my-day-remote-backup.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    });
  }
  if(engine) {
    button('Sync now',()=>run());
    button('Unlink this device',async()=>{
      if(!confirm('Release this device slot? Your local planner will be kept.')) return;
      const current=engine;clearInterval(interval);clearTimeout(debounce);
      try {await current.releaseDevice();if(engine===current) disconnect();}
      catch(error) {if(engine===current) {current.stopped=false;interval=setInterval(run,10000);show({kind:'error',message:error.message});}}
    });
  }
}
function run() {
  if(engine && bridge.canApply()) return engine.run();
}
function schedule() {clearTimeout(debounce);debounce=setTimeout(run,500);}
function disconnect() {
  clearInterval(interval);clearTimeout(debounce);engine?.stop();engine=null;bridge.selectUser(null,false);show({kind:'disconnected'});
}
// The embedding application supplies its existing session and a fresh header provider.
// Call connect again after a user changes. Session headers are never saved here.
window.MyDaySync={
 connect({userId,headers}) {
   disconnect();
   if(typeof userId!=='string'||!userId||typeof headers!=='function') throw Error('Existing user session required');
   const adopt=!localStorage.getItem('my-day-sync-preview-claimed') &&
     confirm('Associate the current preview planner with this user? Choose Cancel to use a separate empty planner.');
   bridge.selectUser(userId,adopt);
   let deviceId=localStorage.getItem('my-day-sync-device-v1');
   if(!deviceId) {deviceId=crypto.randomUUID();localStorage.setItem('my-day-sync-device-v1',deviceId);}
   engine=new SyncEngine({store:new SupabaseStore({headers}),storage:localStorage,userId,deviceId,
     readLocal:bridge.read,writeLocal:bridge.write,canApply:bridge.canApply,onStatus:show});
   show({kind:'Connecting'});interval=setInterval(run,10000);return run();
 },
 disconnect
};
window.addEventListener('my-day-local-change',schedule);
window.addEventListener('focus',run);window.addEventListener('online',run);
show(status);
