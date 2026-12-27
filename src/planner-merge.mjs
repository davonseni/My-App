// Three-way merge for My Day snapshots. Conflicts require an explicit choice.
const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const stable = value => {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k)+':'+stable(value[k])).join(',') + '}';
  return JSON.stringify(value);
};
const equal = (a,b) => stable(a) === stable(b);
function entries(planner) {
  const result = new Map();
  const add = (item, location) => {
    if (!item || typeof item.id !== 'string' || !item.id || result.has(item.id)) throw Error('Missing or duplicate entry ID');
    result.set(item.id, {item, location});
  };
  if (!Array.isArray(planner.days) || planner.days.length !== 7 || !planner.days.every(Array.isArray) || !Array.isArray(planner.archive)) throw Error('Invalid planner');
  planner.days.forEach((day,i) => day.forEach(item => add(item,i)));
  planner.archive.forEach(item => add(item,'archive'));
  return result;
}
export function mergePlanners(base, local, remote) {
  const conflicts = [];
  function mergeValue(path, b, l, r) {
    if (equal(l,r) || equal(r,b)) return clone(l);
    if (equal(l,b)) return clone(r);
    conflicts.push({path, base:clone(b), local:clone(l), remote:clone(r)});
    return clone(l);
  }
  if (![base,local,remote].every(p => p && typeof p.week === 'string')) throw Error('Invalid planner');
  if (base.week !== local.week || base.week !== remote.week) {
    const planner = mergeValue('planner',base,local,remote);
    return {planner:conflicts.length ? null : planner, conflicts};
  }
  const maps = [base,local,remote].map(entries);
  const ids = new Set(maps.flatMap(m => [...m.keys()]));
  const planner = {week:base.week, contacts:{}, projects:[], days:Array.from({length:7},()=>[]), archive:[]};
  for (const name of new Set(['me','partner',...Object.keys(base.contacts||{}),...Object.keys(local.contacts||{}),...Object.keys(remote.contacts||{})])) planner.contacts[name] = mergeValue('contacts.'+name,base.contacts?.[name],local.contacts?.[name],remote.contacts?.[name]);
  const known=new Set(['week','contacts','projects','days','archive']);
  for (const key of new Set([...Object.keys(base),...Object.keys(local),...Object.keys(remote)])) if (!known.has(key)) { const value=mergeValue(key,base[key],local[key],remote[key]); if(value!==undefined) planner[key]=value; }
  planner.projects = mergeValue('projects',base.projects || [],local.projects || [],remote.projects || []);
  for (const id of ids) {
    const entry = mergeValue('entries.'+id,...maps.map(m=>m.get(id)));
    if (!entry) continue;
    if (entry.location === 'archive') planner.archive.push(entry.item);
    else planner.days[entry.location].push(entry.item);
  }
  for (let i=0;i<7;i++) {
    planner.days[i].sort((a,b)=>a.time.localeCompare(b.time)||a.id.localeCompare(b.id));
    if (planner.days[i].length>12) conflicts.push({path:'days.'+i, reason:'Daily entry limit exceeded'});
  }
  return {planner:conflicts.length ? null : planner, conflicts};
}
