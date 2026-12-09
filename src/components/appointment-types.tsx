"use client";
import {useId,useState,useTransition} from 'react';
import {useRouter} from 'next/navigation';
import {createPortal} from 'react-dom';
import {ClipboardList,Pencil,Plus,ChevronDown,X} from 'lucide-react';
import {mutate} from '@/app/actions';
import type {AppData} from '@/lib/types';
import type {Service} from '@/lib/services';
import {money} from './ui';
import {useFieldValidation} from './use-field-validation';
import toggle from './account-access.module.css';
import styles from './appointment-types.module.css';

export default function AppointmentTypes({data,initialClinician}:{data:AppData;initialClinician?:string}) {
 const clinicians=data.practitioners.filter(p=>data.user.role==='admin'||p.id===data.user.id);
 const [clinician,setClinician]=useState(initialClinician || clinicians[0]?.id || '');
 const [editing,setEditing]=useState<Service|null|undefined>();
 const [active,setActive]=useState(true);
 const [expanded,setExpanded]=useState(false);
 const contentId=useId();
 const validation=useFieldValidation(editing!==undefined);
 const activeCount=data.services.filter(s=>s.practitioner_id===clinician && s.active).length;
 const [message,setMessage]=useState<{ok:boolean;message:string}|null>(null);
 const [pending,start]=useTransition(); const router=useRouter();
 const open=(s:Service|null)=>{setEditing(s);setActive(s ? !!s.active:true);setMessage(null);};
 const close=()=>{if(!pending)setEditing(undefined);};
 const save=(payload:unknown,closeModal=false)=>start(async()=>{const result=await mutate('service',payload).catch(()=>({ok:false,message:"Unable to save. Check your connection and try again.",fieldErrors:undefined}));setMessage(result); if(closeModal) validation.show(result.fieldErrors ?? {});if(result.ok){if(closeModal)setEditing(undefined);router.refresh();}});
 return <section className="settings-card">
 <button type="button" className={`settings-card-head ${styles.header}`} aria-expanded={expanded} aria-controls={contentId} onClick={()=>setExpanded(v=>!v)}><span className="settings-card-icon mint"><ClipboardList size={24}/></span><span className={styles.heading}><span className={styles.title}>Manage Appointment Types</span><span className={styles.description}>Customize your services and appointment fees.</span><small className={styles.hint}>{activeCount} active {activeCount===1?'service':'services'}</small></span><ChevronDown size={18} className={styles.chevron} style={{transform:expanded?'rotate(180deg)':undefined}}/></button>
 <div id={contentId} hidden={!expanded}>
 {data.user.role==='admin' && <label>Clinician<select value={clinician} onChange={e=>{setClinician(e.target.value);setEditing(undefined);}}>{clinicians.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
 <div className={styles.list}>{data.services.filter(s=>s.practitioner_id===clinician).map(s=><div className={styles.row} key={s.id}>
 <button type="button" className={styles.service} onClick={()=>open(s)}><span>{s.name}</span><small>{money(s.amount)}</small></button>
 <button type="button" role="switch" aria-label={`${s.name} active`} aria-checked={!!s.active} className={toggle.toggle} disabled={pending} onClick={()=>save({id:s.id,practitionerId:clinician,name:s.name,fee:s.amount/100,active:!s.active})}><span className={toggle.thumb}/></button>
 <button type="button" className={`icon-button ${styles.edit}`} aria-label={`Edit ${s.name}`} onClick={()=>open(s)}><Pencil size={15}/></button>
 </div>)}</div>
 <button type="button" className="button secondary full" disabled={!clinician} onClick={()=>open(null)}><Plus size={16}/>Add Appointment Type</button>
 {editing===undefined && message && <p role="status" className={message.ok?'form-note':'form-error'}>{message.ok?'Appointment type saved.':message.message}</p>}
 </div>
 {editing!==undefined && createPortal(<dialog className={styles.overlay} aria-labelledby={`${contentId}-title`} ref={element=>{if(element && !element.open)element.showModal();}} onCancel={event=>{event.preventDefault();close();}}>
 <div className={`care-modal patient-edit-modal ${styles.surface}`}>
 <div className="modal-top"><div><h2 id={`${contentId}-title`}>{editing?'Edit Appointment Type':'Add Appointment Type'}</h2><p className="muted">Create a service for your patients.</p></div><button type="button" className="icon-button" aria-label="Close" disabled={pending} onClick={close}><X size={21}/></button></div>
 <form ref={validation.form} noValidate className="care-form patient-edit-form" onSubmit={e=>{e.preventDefault(); if(pending)return;const errors=validation.nativeErrors();if(Object.keys(errors).length){validation.show(errors);return;}const f=new FormData(e.currentTarget);save({id:editing?.id,practitionerId:clinician,name:f.get('name'),fee:f.get('fee'),active},true);}}>
 <section className={`care-form-card ${styles.fields}`}>
 <label>Service name <span aria-hidden="true">*</span><input {...validation.props("name")} name="name" required maxLength={100} defaultValue={editing?.name} placeholder="e.g. Follow-up consultation"/>{validation.error("name")}</label>
 <label>Appointment fee (₹) <span aria-hidden="true">*</span><input {...validation.props("fee")} name="fee" type="number" required min={0} max={1000000} step="0.01" defaultValue={editing ? editing.amount/100:undefined} placeholder="Enter amount"/>{validation.error("fee")}</label>
 <div className={styles.row}><div>Active<small className={styles.hint}>Available for new bookings</small></div><button type="button" role="switch" aria-label="Active" aria-checked={active} className={toggle.toggle} onClick={()=>setActive(v=>!v)}><span className={toggle.thumb}/></button></div>
 </section>
 {message && !message.ok && <p role="alert" className="form-error">{message.message}</p>}
 <div className="care-modal-actions"><button type="button" className="button secondary" disabled={pending} onClick={close}>Cancel</button><button className="button primary" disabled={pending}>{pending?'Saving…':'Save Type'}</button></div>
 </form></div></dialog>,document.body)}
 </section>;
}
