'use strict';
const crypto=require('node:crypto');
const norm=v=>String(v??'').normalize('NFKC').trim().replace(/\s+/g,' ').toUpperCase();
const safe=v=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=190&&!/[<>&"'`\u0000-\u001f\u007f]/.test(v);
const idok=v=>Number.isSafeInteger(v)&&v>0;
const pair=(a,b)=>JSON.stringify([norm(a),norm(b)]);
const key=r=>`${r.class_id}:${r.section_id}`;
const hash=v=>crypto.createHash('sha256').update(v).digest('hex').slice(0,32);
function buildPlan(rows,docs,source){
 const items=[], reasons={};const note=k=>reasons[k]=(reasons[k]||0)+1;
 const work=docs.map(d=>({id:d.id,data:{...d.data}})); const labels=new Map(),keys=new Map(),classNames=new Map();
 for(const r of rows){if(!idok(r.class_id)||!idok(r.section_id)||!safe(r.className)||!safe(r.sectionName))throw Error('invalid_master_record');let p=pair(r.className,r.sectionName);labels.set(p,(labels.get(p)||0)+1);keys.set(key(r),(keys.get(key(r))||0)+1);const name=norm(r.className);if(!classNames.has(name))classNames.set(name,new Set());classNames.get(name).add(r.class_id);}
 const usable=[];
 for(const r of rows){const k=key(r),p=pair(r.className,r.sectionName);const conflict=why=>note(why);
  if(labels.get(p)!==1||keys.get(k)!==1||classNames.get(norm(r.className)).size!==1){conflict('master_ambiguous_erp');continue;}
  const owner=d=>d.data.msp2Master;const sameClass=work.filter(d=>norm(d.data.className)===norm(r.className));
  const linkedClass=work.filter(d=>owner(d)?.source===source&&owner(d)?.classId===r.class_id);
  if(linkedClass.some(d=>norm(d.data.className)!==norm(r.className))){conflict('master_class_rename_review');continue;}
  const linked=work.filter(d=>owner(d)?.source===source&&owner(d)?.key===k);
  const matching=work.filter(d=>pair(d.data.className,d.data.sectionName)===p);
  if(linked.length>1||matching.length>1||linked.some(d=>!matching.some(x=>x.id===d.id))){conflict('master_section_conflict');continue;}
  const classIds=new Set(sameClass.map(d=>d.data.classId));
  if(new Set(sameClass.map(d=>d.data.className)).size>1||classIds.size>1||[...classIds].some(x=>!safe(x))||sameClass.some(d=>owner(d)&&(owner(d).source!==source||owner(d).classId!==r.class_id))){conflict('master_class_id_conflict');continue;}
  const mark={source,key:k,classId:r.class_id,sectionId:r.section_id};
  if(matching.length){const d=matching[0];if(!safe(d.data.sectionId)||d.id!==d.data.sectionId||owner(d)&&(owner(d).source!==source||owner(d).key!==k)){conflict('master_existing_identity_review');continue;}
   if(!owner(d)){items.push({kind:'link',id:d.id,data:{msp2Master:mark}});d.data.msp2Master=mark;note('master_linked');}else note('master_unchanged');usable.push(d.data);continue;
  }
  const classId=classIds.size?[...classIds][0]:'cls_erp_'+hash(source+':'+r.class_id);
  const sectionId='sec_erp_'+hash(source+':'+k);
  if(work.some(d=>d.id===sectionId||d.data.sectionId===sectionId)){conflict('master_id_collision');continue;}
  const data={className:sameClass.length?sameClass[0].data.className:r.className,sectionName:r.sectionName,classId,sectionId,shortCode:'',registerName:'',subjects:[],optionalSubjects:[],attendanceExempt:[],msp2Master:mark};
  items.push({kind:'new',id:sectionId,data});work.push({id:sectionId,data});usable.push(data);note('master_new');note('master_subject_setup_required');
 }
 // Never remove old or local-only structures automatically.
 for(const d of docs)if(d.data.msp2Master?.source===source&&!keys.has(d.data.msp2Master.key))note('master_removed_review');
 return {items,reasons,usable};
}
async function syncMasters(db,targets,rows,source,write){const results={};for(const [code,t] of Object.entries(targets)){const collection=db.collection(t.prefix+'institute_structure');const query=collection.limit(1001);const run=async(tx)=>{const snap=tx?await tx.get(query):await query.get();if(snap.size>1000)throw Error('structure_scan_limit');const plan=buildPlan(rows.filter(r=>r.branch===code),snap.docs.map(d=>({id:d.id,data:d.data()})),source);if(tx){if(plan.items.length>400)throw Error('master_write_limit');for(const item of plan.items){const ref=collection.doc(item.id);if(item.kind==='new')tx.create(ref,{...item.data,createdAt:new Date()});else tx.update(ref,item.data);}}return plan;};results[code]=write?await db.runTransaction(run):await run(null);}return results;}
module.exports={buildPlan,syncMasters};
