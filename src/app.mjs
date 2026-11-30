import './style.css';
import { first, all, review } from './report.mjs';
import { icon } from './icons.mjs';

const get=(id)=>document.getElementById(id);
const escape=(value)=>String(value??'').replace(/[&<>"']/g,(key)=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[key]);
const integer=(n)=>Number(n).toLocaleString('en-US');
const rounded=(n)=>Math.round(n);
const config={
  direct:[['lock','Lock chain','lock'],['writes','Write probes','wire'],['decision','Decision','stop']],
  staged:[['lock','Bounded DDL','lock'],['writes','Write probes','wire'],['resume','Backfill','restart'],['decision','Decision','check']],
};
const order=Object.entries(config).flatMap(([path,steps])=>steps.map(([key])=>[path,key]));
let report, metrics, request=0, active=['direct','writes'];

function choose(path,key, keepFocus=false) {
  active=[path,key];
  render();
  const target = `#path=${path}&step=${key}`;
  if(location.hash !== target) history.replaceState(null,'',target);
  if(keepFocus) get(path).querySelector(`[data-stage="${key}"]`)?.focus({preventScroll:true});
}

function lockEvidence(path) {
  const events=report.paths[path];
  const holder=first(events,'holder');
  const ddl=first(events,'ddl-wait');
  const reader=first(events,'reader-wait');
  const ended=metrics.lock[path];
  const detail=path==='direct' ? 'A held write queued ALTER TABLE. The new read queued behind the waiting ALTER.'
    : 'The ALTER timed out, and the read recovered while the original write transaction was still open.';
  return {title:path==='direct'?'A read queued behind ALTER':'The reader recovered before release',
    measure:`${rounded(ended.durationMs)} ms`,unit:'Reader elapsed time',detail,
    columns:['Session','Lock / result','Waiting for'],
    records:[[`Write · ${holder.pid}`,'RowExclusiveLock','Holding'],
      [`ALTER · ${ddl.pid}`,'AccessExclusiveLock',holder.pid],
      [`Read · ${reader.pid}`,'AccessShareLock',ddl.pid],
      ...(path==='staged'?[[`ALTER · ${ddl.pid}`,'55P03','Lock timeout']]:[])],
    raw:[holder,ddl,reader,...(path==='staged'?[metrics.timeout]:[]),ended]};
}

function writerEvidence(path) {
  const records=all(report.paths[path],'write');
  const count = path==='direct' ? metrics.directOk : metrics.stagedOk;
  const failed=records.filter((row)=>!row.ok);
  return {title:failed.length ? (path==='direct'?'The old writer lost its column':'A staged write probe failed') : 'Both writer shapes passed',
    measure:`${count} / ${records.length}`,unit:'Write probes passed',
    detail:failed.length ? `${failed.length} of the declared write probes returned a PostgreSQL error after the schema change.`
      : 'Both shapes wrote successfully. The compatibility trigger keeps the old and new columns in agreement.',
    columns:['Client','Order ID','Result'],
    records:records.map((row)=>[row.writer==='legacy'?'Legacy':'Next',row.row,row.ok?'Committed':row.code]),
    raw:[first(report.paths[path],'schema'), ...records]};
}

function backfillEvidence() {
  const { restart, skipped, batches, early }=metrics;
  return {title:'A skipped row holds the release',measure:`${early.pending} pending`,unit:'Interim HOLD',
    detail:`The worker restarted as a new process with ${integer(restart[1].committed)} rows committed. Row ${skipped.row} stayed pending under a lock until it could be revisited.`,
    columns:['Checkpoint','Observed result','Worker'],
    records:[['Pre-commit stop',`${batches[0].committed} rows committed`,batches[0].worker],
      ['Committed restart',`${integer(restart[1].committed)} rows retained`,restart[1].worker],
      ['Empty batch',`Row ${skipped.row} still pending`,'HOLD'],
      ['After lock release',`+${batches.at(-1).attempted} row`,batches.at(-1).worker]],
    raw:[...restart,...batches,skipped,early]};
}

function decisionEvidence(path) {
  if(path==='direct') {
    const a=writerEvidence(path);
    const held=metrics.verdict==='HOLD';
    return {...a,title:held?'Hold the direct release':'Review the direct release',measure:metrics.verdict,unit:'Recorded final verdict',
      detail:held?'Every declared writer probe must pass before the release can proceed. A declared probe failed.'
        :'Every declared probe passed. The direct path supplies writer evidence for further release review.'};
  }
  const f=metrics.final;
  return {title:metrics.stagedVerdict==='ALLOW'?'Compatible read cutover':'Hold the staged release',measure:metrics.stagedVerdict,unit:'Recorded final verdict',
    detail:metrics.stagedVerdict==='ALLOW'
      ? 'Every declared writer probe passed. Reconciliation found no missing or unequal values, and PostgreSQL validated the equality constraint.'
      : 'The staged path still has an incomplete or failed release check.',
    columns:['Release check','Observed'],
    records:[['Missing values',f.pending],['Unequal values',f.mismatches],['Rows checked',integer(f.total)],
      ['Validated constraint',f.enforced?'Yes':'No']],
    raw:[metrics.early,first(report.paths.staged,'mismatch-rejected'),f,first(report.paths.staged,'rollback-read')]};
}

function explain(path,key) {
  if(key==='lock') return lockEvidence(path);
  if(key==='writes') return writerEvidence(path);
  if(key==='resume') return backfillEvidence();
  return decisionEvidence(path);
}

function renderPath(path) {
  const isDirect=path==='direct';
  const count=isDirect?metrics.directOk:metrics.stagedOk;
  const status=isDirect?metrics.verdict:metrics.stagedVerdict;
  const label=isDirect?'Direct change':'Staged change';
  const route=get(path);
  route.dataset.verdict=status.toLowerCase();
  route.innerHTML=`<div class="route-name"><strong>${label}</strong><span>${count}/${metrics.attempts} writes</span></div>
  <div class="route-steps">${config[path].map(([key,label,glyph])=>{
    const selected=active[0]===path&&active[1]===key;
    const decision=key==='decision';
    const symbol=decision?(status==='ALLOW'?'check':status==='HOLD'?'stop':'right'):glyph;
    return `<button type="button" class="node ${decision?'decision':''}" data-stage="${key}" aria-pressed="${selected}" aria-label="${isDirect?'Direct':'Staged'} ${decision?`final verdict ${status}`:label}">
      <i>${icon(symbol)}</i><span>${decision?`<small>Final verdict</small>${status}`:label}</span></button>`;
  }).join('')}</div>`;
}

function render() {
  const [path,key]=active;
  get('diagram').dataset.path=path;
  get('review').dataset.step=key;
  get('diagram').dataset.stagedVerdict=metrics.stagedVerdict.toLowerCase();
  renderPath('direct');
  renderPath('staged');
  const e=explain(path,key);
  get('selected-path').textContent=path==='direct'?'Direct change':'Staged change';
  get('evidence-title').textContent=e.title;
  get('measure').textContent=e.measure;
  get('measure-caption').textContent=e.unit;
  get('finding').textContent=e.detail;
  const tableWrap=get('table-wrap');
  if(e.records.length>8){
    tableWrap.setAttribute('tabindex','0');
    tableWrap.setAttribute('role','region');
    tableWrap.setAttribute('aria-label','Evidence rows');
  }else{
    for(const name of ['tabindex','role','aria-label']) tableWrap.removeAttribute(name);
  }
  get('records').innerHTML=`<thead><tr>${e.columns.map((c)=>`<th scope="col">${escape(c)}</th>`).join('')}</tr></thead>
  <tbody>${e.records.map((row)=>`<tr>${row.map((item)=>`<td>${escape(item)}</td>`).join('')}</tr>`).join('')}</tbody>`;
  get('raw').textContent=JSON.stringify(e.raw,null,2);
  const index=order.findIndex(([a,b])=>a===path&&b===key);
  get('previous').disabled=index===0;
  get('next').disabled=index===order.length-1;
  get('current-position').textContent=`${path==='direct'?'Direct':'Staged'} · ${config[path].find(([option])=>key===option)[1]}`;
}

function install(file) {
  const result=review(file);
  report=file;
  metrics=result;
  get('loading').hidden=true;
  get('review').hidden=false;
  get('source').textContent=`Recorded PostgreSQL ${file.database.version.replace(/\s*\([^)]*\)/g,'')}`;
  get('fixture').textContent=`${integer(file.fixture.rows)} seeded rows · ${result.attempts} write probes`;
  get('seed').textContent=`${integer(file.fixture.rows)} rows`;
  get('capture-date').textContent=`Captured ${String(file.capturedAt).slice(0,10)} UTC`;
  const params=new URLSearchParams(location.hash.slice(1));
  const pair=order.find(([path,key])=>path===params.get('path')&&key===params.get('step'));
  active=pair || ['direct','writes'];
  render();
}
function announce(message){
  get('notice').textContent=message;
  get('notice').hidden=!message;
}
for(const path of Object.keys(config)){
  get(path).addEventListener('click',(event)=>{
    const button=event.target.closest('[data-stage]');
    if(button) choose(path,button.dataset.stage,true);
  });
}
get('inspect-locks').addEventListener('click',()=>choose('direct','lock',true));
for(const [id,relative] of [['previous',-1],['next',1]]){
  get(id).addEventListener('click',()=>{
    const index=order.findIndex(([path,key])=>path===active[0]&&key===active[1]);
    const target=order[index+relative];
    if(target) choose(...target);
  });
}
get('download').addEventListener('click',()=>{
  const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)+'\n'],{type:'application/json'}));
  const a=document.createElement('a'); a.href=url;a.download='migration-gate-report.json';a.click();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
});
get('open').addEventListener('click',()=>get('file').click());
get('file').addEventListener('change',async(event)=>{
  const file=event.target.files[0];
  event.target.value='';
  if(!file)return;
  const operation=++request;
  try{
    if(file.size>2*1024*1024)throw new Error('Choose a report smaller than 2 MiB.');
    const text=await file.text();
    let parsed;
    try{parsed=JSON.parse(text);}catch{throw new Error('Choose a valid report JSON.');}
    if(operation!==request)return;
    install(parsed);
    announce('');
  }catch(error){if(operation===request)announce(error.message);}
});
window.addEventListener('hashchange',()=>{
  const params=new URLSearchParams(location.hash.slice(1));
  const pair=order.find(([path,key])=>path===params.get('path')&&key===params.get('step'));
  if(report&&pair) choose(...pair);
});
(async()=>{
  try{
    const response=await fetch(new URL('./data/postgres-17.json',document.baseURI));
    if(!response.ok)throw new Error('Sample missing');
    const json=await response.json();
    if(!report)install(json);
  }catch{
    if(!report)get('loading').textContent='The sample could not load. Open a saved rehearsal report to continue.';
  }
})();
