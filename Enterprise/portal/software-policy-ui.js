/* Exact inventory matching; this screen never dispatches an endpoint action. */
window.SoftwarePolicy=(()=>{
 let api,policy,evaluation,offset=0;
 async function render(deps){
  api=deps;
  [policy,evaluation]=await Promise.all([api.request('software-policy'),api.request('software-policy/evaluation?limit=5&offset='+offset)]);
  const {display,header,button,kpi,E,date}=api;
  display(header('Software policy','Review installed applications against your workspace allowlist.',button('Refresh','refresh')+(api.writable()?button('Add rule','software-rule-new','','action'):''))+
   `<div class="noc-state">Detection only · policy revision ${E(policy.revision)}. Rules compare reported names, publishers and optional exact versions. They do not block execution, install or uninstall software.</div>`+
   `<div class="noc-grid">${kpi('Devices evaluated',evaluation.summary.evaluated,'','This page only')}${kpi('Need review',evaluation.summary.review_required,'warn','Unlisted, blocked or required application missing')}${kpi('Not evaluated',evaluation.summary.not_evaluated,'','No saved policy, missing or stale evidence')}</div>`+
   `<section class="card"><div class="noc-section-title"><h3>Allowlist & block rules</h3><span>${policy.rules.length} / 200 rules</span></div><p class="muted">Name and publisher must both match, ignoring letter case and outer spaces. A blank version matches any reported version. A block rule takes priority. Required means detect absence in a recent report.</p><div class="noc-scroll"><table><thead><tr><th>Application / publisher</th><th>Version</th><th>Decision</th><th>Required</th><th>State</th><th>Edit</th></tr></thead><tbody>${policy.rules.map((r,i)=>`<tr><td>${E(r.name)}<br><small>${E(r.publisher)}</small></td><td>${E(r.version??'Any version')}</td><td>${E(r.decision)}</td><td>${r.required?'Yes':'No'}</td><td>${r.enabled?'Enabled':'Disabled'}</td><td>${api.writable()?button('Edit','software-rule-edit',i):'Read only'}</td></tr>`).join('')||'<tr><td colspan="6">No rules saved. Add your organization’s approved software explicitly.</td></tr>'}</tbody></table></div></section>`+
   `<section class="card"><h3>Inventory comparison</h3><p class="muted">Reports older than ${evaluation.max_report_age_hours} hours are not evaluated. Inventory covers the agent account’s visibility. Matching a report does not attest software execution control or security.</p><div class="noc-filters"><input id="software-review-search" aria-label="Search software policy results" placeholder="Search application, publisher or host"><select id="software-review-state" aria-label="Software policy result"><option value="all">All results</option><option value="BLOCKED">Blocked by policy</option><option value="NOT_ALLOWLISTED">Not allowlisted</option><option value="APPROVED">Approved</option><option value="NOT_EVALUATED">Not evaluated</option></select></div><div id="software-review-results"></div><footer>${offset?button('Previous devices','software-page',Math.max(0,offset-5)):''}${evaluation.next_offset!==null?button('Next devices','software-page',evaluation.next_offset):''}<span class="muted">Devices ${offset+1}–${offset+evaluation.devices.length} · ${evaluation.complete_fleet?'Complete returned fleet':'Paginated fleet'}</span></footer></section>`+
   `<section class="card"><h3>Policy change history</h3><p class="muted">Each saved revision is recorded with its author and time. Latest 20 changes shown.</p><div class="noc-scroll"><table><thead><tr><th>Revision</th><th>Actor ID</th><th>Rules</th><th>Saved</th></tr></thead><tbody>${policy.history.map(h=>`<tr><td>${E(h.revision)}</td><td>${E(h.actor_id)}</td><td>${E(h.rule_count)}</td><td>${E(date(h.created_at))}</td></tr>`).join('')||'<tr><td colspan="4">No policy changes recorded.</td></tr>'}</tbody></table></div></section>`);
  results();
 }
 function results(){
  const {E,badge,button,date}=api,q=document.getElementById('software-review-search').value.toLowerCase(),state=document.getElementById('software-review-state').value;
  document.getElementById('software-review-results').innerHTML=evaluation.devices.map((d,di)=>({d,di})).sort((a,b)=>Boolean(b.d.apps.length)-Boolean(a.d.apps.length)).map(({d,di})=>{
   const apps=d.apps.map((a,ai)=>({...a,ai})).filter(a=>(state==='all'||a.policy_status===state)&&[d.hostname,a.DisplayName,a.Publisher,a.DisplayVersion].join(' ').toLowerCase().includes(q));
   return `<details class="software-device" ${d.apps.length?'open':''}><summary><strong>${E(d.hostname)}</strong> ${badge(d.policy_status.replaceAll('_',' ').toLowerCase(),d.policy_status==='REVIEW_REQUIRED'?'warn':'info')} · ${['AGENT_REPORTED','STALE_REPORT'].includes(d.evidence_status)?d.apps.length+' reported applications':'Inventory unavailable'}</summary><p class="muted">${E(d.evidence_status)} · ${E(date(d.received_at))}</p>${d.missing_required.length?`<p class="noc-error">Required applications not found in this report: ${d.missing_required.map(r=>E(r.name)+' ('+E(r.publisher)+', '+E(r.version??'any version')+')').join('; ')}</p>`:''}<div class="noc-scroll"><table><thead><tr><th>Application</th><th>Publisher / version</th><th>Result</th><th>Rule</th></tr></thead><tbody>${apps.map(a=>`<tr><td>${E(a.DisplayName)}</td><td>${E(a.Publisher??'Not reported')}<br><small>${E(a.DisplayVersion??'Not reported')}</small></td><td>${badge(a.policy_status,a.policy_status==='APPROVED'?'ok':a.policy_status==='NOT_EVALUATED'?'info':'warn')}</td><td>${api.writable()?button('Create rule','software-rule-from',di+':'+a.ai):'Read only'}</td></tr>`).join('')||'<tr><td colspan="4">No matching applications on this page.</td></tr>'}</tbody></table></div></details>`;
  }).join('')||'<p>No devices returned.</p>';
 }
 function editor(index=-1,app){
  const {E,field,dialog,button}=api,r=policy.rules[index]||{name:app?.DisplayName||'',publisher:app?.Publisher||'',version:null,decision:'allow',required:false,enabled:true};
  dialog(index<0?'Add software rule':'Edit software rule',`<p class="muted">Saving changes detection policy only. No endpoint software is changed.</p>${field('Application name','software-rule-name',`<input id="software-rule-name" maxlength="512" value="${E(r.name)}">`)}${field('Publisher','software-rule-publisher',`<input id="software-rule-publisher" maxlength="512" value="${E(r.publisher)}">`)}${field('Exact version (blank = any)','software-rule-version',`<input id="software-rule-version" maxlength="256" value="${E(r.version??'')}">`)}${field('Decision','software-rule-decision',`<select id="software-rule-decision"><option value="allow" ${r.decision==='allow'?'selected':''}>Allow</option><option value="block" ${r.decision==='block'?'selected':''}>Block</option></select>`)}<p><label><input id="software-rule-required" type="checkbox" ${r.required?'checked':''}> Required application (allow rules only)</label></p><p><label><input id="software-rule-enabled" type="checkbox" ${r.enabled?'checked':''}> Rule enabled</label></p><footer>${button('Save rule','software-rule-save',index,'action')}</footer>`);
 }
 async function action(act,value){
  if(!act.startsWith('software-'))return false;
  if(act==='software-page'){offset=Number(value);await render(api);return true}
  if(!api.writable())throw Error('Software policy is read only for your role');
  if(act==='software-rule-new')editor();
  if(act==='software-rule-edit')editor(Number(value));
  if(act==='software-rule-from'){const [di,ai]=value.split(':').map(Number);editor(-1,evaluation.devices[di].apps[ai])}
  if(act==='software-rule-save'){
   const get=id=>document.getElementById('software-rule-'+id),index=Number(value),rules=policy.rules.slice();
   const r={name:get('name').value,publisher:get('publisher').value,version:get('version').value.trim()||null,decision:get('decision').value,required:get('required').checked,enabled:get('enabled').checked};
   if(r.required&&r.decision!=='allow')throw Error('Only an allowed application can be required.');
   if(index<0)rules.push(r);else rules[index]=r;
   await api.request('software-policy',{revision:policy.revision,rules},'PUT');
   document.getElementById('noc-dialog')?.close();await render(api);
  }
  return true;
 }
 document.addEventListener('input',e=>{if(e.target.id==='software-review-search')results()});
 document.addEventListener('change',e=>{if(e.target.id==='software-review-state')results()});
 return {render,action};
})();
