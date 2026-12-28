"use client";
import {useState,useTransition} from 'react';
import {FileText,Pencil,Plus,Trash2} from 'lucide-react';
import {mutate} from '@/app/actions';
import type {AppData} from '@/lib/types';
import type {CareRecordTemplate} from '@/lib/care-record-templates';
import {Modal} from './ui';
import ClinicalForm from './clinical-form';
import styles from './appointment-types.module.css';

export default function CareRecordTemplates({data}:{data:AppData}){
 const [expanded,setExpanded]=useState(false),[editing,setEditing]=useState<CareRecordTemplate|null|undefined>();
 const [fieldErrors,setFieldErrors]=useState<Record<string,string>>({}),[message,setMessage]=useState(''),[error,setError]=useState(false);
 const [pending,start]=useTransition();
 const templates=data.careRecordTemplates;
 const close=()=>{if(!pending)setEditing(undefined);};
 const save=(payload:unknown)=>start(async()=>{
   const result=await mutate('careTemplate',payload).catch(()=>({ok:false,message:'Unable to save the template.',fieldErrors:undefined}));
   setFieldErrors(result.fieldErrors??{});
   setError(!result.ok);
   setMessage(result.message);
   if(result.ok)setEditing(undefined);
 });
 const remove=(template:CareRecordTemplate)=>{
   if(!window.confirm(`Delete template “${template.name}”? Existing care records will not change.`))return;
   start(async()=>{const result=await mutate('deleteCareTemplate',{id:template.id}).catch(()=>({ok:false,message:'Unable to delete the template.'}));setMessage(result.message);setError(!result.ok);});
 };
 return <section className={`settings-card ${styles.managerCard}`}>
   <div className="settings-card-head"><span className="settings-card-icon mint"><FileText size={24}/></span><div className={styles.heading}><h3>Care Record Templates</h3><small className={styles.hint}>{templates.length} {templates.length===1?'template':'templates'}</small></div></div>
   <button type="button" className="button secondary" onClick={()=>setExpanded(true)}>Manage</button>
   {expanded&&<Modal title="Manage Care Record Templates" onClose={()=>{if(!pending&&editing===undefined)setExpanded(false);}} className={styles.managerModal}>
     <div className={styles.list}>{templates.map(template=><div className={styles.row} key={template.id}><button type="button" className={styles.service} onClick={()=>{setFieldErrors({});setError(false);setEditing(template);}}><span>{template.name}</span><small>{template.formType==='clinical'?'Clinical note':template.formType==='chiropractic'?'Chiropractic':'Physiotherapy'}</small></button><button type="button" className={`icon-button ${styles.edit}`} aria-label={`Edit ${template.name}`} onClick={()=>{setFieldErrors({});setError(false);setEditing(template);}}><Pencil size={15}/></button><button type="button" className={`icon-button ${styles.edit}`} aria-label={`Delete ${template.name}`} disabled={pending} onClick={()=>remove(template)}><Trash2 size={15}/></button></div>)}</div>
     <div className={styles.actions}><button type="button" className="button secondary" onClick={()=>{setFieldErrors({});setError(false);setEditing(null);}}><Plus size={16}/>Add Template</button></div>
     {message&&editing===undefined&&<p role={error?'alert':'status'} className={error?'form-error':'form-note'}>{message}</p>}
   </Modal>}
   {editing!==undefined&&<Modal className="care-modal care-record-modal" title={editing?'Edit Care Record Template':'Add Care Record Template'} subtitle="Reusable text only. Patient and visit details stay out of templates." onClose={close}>{error&&<p role="alert" className="form-error">{message}</p>}<ClinicalForm key={editing?.id??'new'} appointments={[]} patients={[]} specialty={data.user.specialty} pending={pending} fieldErrors={fieldErrors} onCancel={close} templateDraft={editing} onSaveTemplate={save}/></Modal>}
 </section>;
}
