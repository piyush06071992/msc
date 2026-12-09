/* Read-only owner summary for the isolated 2027–28 ERP pilot. */
(() => {
  'use strict';
  const $=id=>document.getElementById('erp27-'+id), card=$('card'), access=window.MinervaAdminAccess;
  if(!card || !access?.isOwner || !window.firebase) return;
  const fields=['students','classes','pairs','roll','section'];
  const norm=v=>String(v??'').normalize('NFKC').trim().toUpperCase();
  let busy=false, request=0, watching=false;
  const clear=()=>{fields.forEach(k=>$(k).textContent='—');$('checked').textContent='';};
  const branch=()=> $('branch').value;
  const link=()=>{$('open').href='erp-sync.html?branch='+encodeURIComponent(branch());};
  const start=sessionStorage.getItem('minervaAdminCenter');if(['GHUMARWIN','DHARAMSHALA'].includes(start))$('branch').value=start;
  link();
  async function load(){
    if(busy)return;busy=true;const seq=++request;const code=branch();clear();$('refresh').disabled=true;$('branch').disabled=true;$('status').textContent='Checking owner access…';
    try{
      const who=await access.call('whoami');
      if(who?.ok!==true||who.role!=='owner'||!firebase.auth().currentUser)throw Error('Owner sign-in required.');
      const uid=firebase.auth().currentUser.uid;
      if(!watching){watching=true;firebase.auth().onAuthStateChanged(u=>{if(!u||u.uid!==uid){++request;clear();$('status').textContent='Sign in again to see ERP records.';card.style.display='none';}});}
      const db=firebase.firestore();const bs=await db.collection('branches').get({source:'server'});const branches=bs.docs.map(d=>d.data());
      const matches=branches.filter(b=>norm(b.code||b.name)===code&&norm(b.status)!=='INACTIVE');if(matches.length!==1)throw Error('Target branch missing or duplicate.');
      const sessions=(matches[0].sessions||[]).filter(s=>/^2027\s*[-–—]\s*(28|2028)$/.test(String(s.name??'').trim()));
      if(sessions.length!==1)throw Error('Target session missing or duplicate.');
      const prefix=sessions[0].dataPrefix;const expected=code.toLowerCase()+'_2027_28_';
      if(prefix!==expected||branches.flatMap(b=>Array.isArray(b.sessions)?b.sessions:[]).filter(s=>s.dataPrefix===prefix).length!==1)throw Error('Unsafe session prefix.');
      const [ss,st,ws]=await Promise.all([db.collection(prefix+'students').limit(1001).get({source:'server'}),db.collection(prefix+'institute_structure').limit(1001).get({source:'server'}),db.collection(prefix+'erp_sync_status').doc('latest').get({source:'server'})]);
      if(ss.size>1000||st.size>1000)throw Error('Summary record limit exceeded. Open ERP viewer.');
      if(seq!==request||firebase.auth().currentUser?.uid!==uid)return;
      const students=ss.docs.map(d=>d.data()), structures=st.docs.map(d=>d.data());
      $('students').textContent=students.length;$('classes').textContent=new Set(structures.map(d=>norm(d.className)).filter(Boolean)).size;
      $('pairs').textContent=new Set(structures.filter(d=>norm(d.className)&&norm(d.sectionName)).map(d=>JSON.stringify([norm(d.className),norm(d.sectionName)]))).size;
      $('roll').textContent=students.filter(d=>!norm(d.rollNo)).length;$('section').textContent=students.filter(d=>!norm(d.section)).length;
      const w=ws.exists?ws.data():null,t=w?.completedAt?.toDate?.();const valid=w?.mode==='apply'&&w.session===21&&w.branch===code&&t instanceof Date&&Number.isFinite(t.getTime());
      $('status').textContent=valid?'Last completed live run: '+t.toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})+' IST · '+(Date.now()-t.getTime()>180000?'No recent completion — check ERP report':'Recent completion recorded'):'No completed live run recorded. Counts are actual stored records.';
      $('checked').textContent='Database checked: '+new Date().toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})+' IST · Refresh to reload actual records.';
      card.style.display='';
    }catch(e){if(seq===request){clear();$('status').textContent=e.code==='permission-denied'?'Access denied by Firestore rules.':e.message||'Unable to read ERP data.';}}
    finally{busy=false;$('refresh').disabled=false;$('branch').disabled=false;}
  }
  $('refresh').addEventListener('click',load);$('branch').addEventListener('change',()=>{link();load();});load();
})();
