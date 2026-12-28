"use client";
import {useState,useTransition} from 'react';
import {FileText,Pencil,Plus,Trash2,Eye} from 'lucide-react';
import {mutate} from '@/app/actions';
import type {AppData} from '@/lib/types';
import type {InvoiceTemplate} from '@/lib/invoice-templates';
import {Modal} from './ui';
import styles from './appointment-types.module.css';

export default function InvoiceTemplates({data}:{data:AppData}){
  const [open,setOpen]=useState(false),[editing,setEditing]=useState<InvoiceTemplate|null|undefined>();
  const [pending,start]=useTransition(),[message,setMessage]=useState(''),[error,setError]=useState(false);
  const templates=data.invoiceTemplates,selected=data.defaultInvoiceTemplateId;
  const submit=(action:string,payload:unknown,done?:()=>void)=>start(async()=>{
    const result=await mutate(action,payload).catch(()=>({ok:false,message:'Unable to save. Check your connection and try again.'}));
    setMessage(result.message);setError(!result.ok);
    if(result.ok)done?.();
  });
  const closeEditor=()=>{if(!pending)setEditing(undefined);};
  return <section className={`settings-card ${styles.managerCard}`}>
    <div className="settings-card-head"><span className="settings-card-icon mint"><FileText size={24}/></span><div className={styles.heading}><h3>Invoice Templates</h3><small className={styles.hint}>{templates.length} {templates.length===1?'template':'templates'}</small></div></div>
    <button type="button" className="button secondary" onClick={()=>setOpen(true)}>Manage</button>
    {open&&<Modal title="Manage Invoice Templates" className={styles.managerModal} onClose={()=>{if(!pending&&editing===undefined)setOpen(false);}}>
      <div className={styles.list}>{templates.map(template=><div className={`${styles.row} ${styles.invoiceRow}`} key={template.id}>
        <button type="button" className={styles.service} onClick={()=>setEditing(template)}><span>{template.name}{selected===template.id?' · Default':''}</span><small>{template.title}</small></button>
        <a className={`icon-button ${styles.edit}`} href={`/api/invoice-template-preview?id=${encodeURIComponent(template.id)}`} target="_blank" rel="noreferrer" aria-label={`Preview ${template.name}`} title="Preview PDF"><Eye size={15}/></a>
        <button type="button" className={`icon-button ${styles.edit}`} aria-label={`Edit ${template.name}`} onClick={()=>setEditing(template)}><Pencil size={15}/></button>
        <button type="button" className={`icon-button ${styles.edit}`} aria-label={`Delete ${template.name}`} disabled={pending} onClick={()=>{if(window.confirm(`Delete template “${template.name}”? Existing invoices will not change.`))submit('deleteInvoiceTemplate',{id:template.id});}}><Trash2 size={15}/></button>
        <button type="button" className="button secondary" disabled={pending||selected===template.id} onClick={()=>submit('defaultInvoiceTemplate',{id:template.id})}>{selected===template.id?'Default':'Set default'}</button>
      </div>)}</div>
      <div className={styles.actions}><button type="button" className="button secondary" disabled={!selected||pending} onClick={()=>submit('defaultInvoiceTemplate',{id:''})}>Use standard default</button><button type="button" className="button secondary" onClick={()=>{setMessage('');setEditing(null);}}><Plus size={16}/>Add Template</button></div>
      {message&&editing===undefined&&<p role={error?'alert':'status'} className={error?'form-error':'form-note'}>{message}</p>}
    </Modal>}
    {editing!==undefined&&<Modal title={editing?'Edit Invoice Template':'Add Invoice Template'} subtitle="Presentation only. Billing details remain unchanged." className={styles.managerModal} onClose={closeEditor}>
      <form onSubmit={event=>{event.preventDefault();if(pending||!event.currentTarget.reportValidity())return;const form=new FormData(event.currentTarget);submit('invoiceTemplate',{id:editing?.id,name:form.get('name'),title:form.get('title'),subtitle:form.get('subtitle'),footerNote:form.get('footerNote'),showPaymentDetails:form.has('showPaymentDetails')},()=>setEditing(undefined));}}>
        <div className={styles.templateFields}>
          <label>Template name<input name="name" required maxLength={100} defaultValue={editing?.name||''}/></label>
          <label>Invoice heading<input name="title" required maxLength={80} defaultValue={editing?.title||'Invoice Receipt'}/></label>
          <label>Subtitle<input name="subtitle" maxLength={160} defaultValue={editing?.subtitle??'Payment record for clinic services'}/></label>
          <label>Optional footer note<textarea name="footerNote" maxLength={240} rows={2} defaultValue={editing?.footerNote||''}/></label>
          <label className={styles.templateOption}><input type="checkbox" name="showPaymentDetails" defaultChecked={editing?.showPaymentDetails??true}/> Show additional payment details section</label>
        </div>
        {error&&<p role="alert" className="form-error">{message}</p>}
        <div className={styles.actions}><button type="button" className="button secondary" onClick={closeEditor}>Cancel</button><button className="button primary" disabled={pending}>{pending?'Saving…':'Save Template'}</button></div>
      </form>
    </Modal>}
  </section>;
}
