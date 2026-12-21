import {z} from 'zod';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {all,audit,id,one,run,settingsConflictTarget,transaction} from './db';
import type {User} from './types';

const input=z.object({
  id:z.string().regex(/^ITP-[a-f0-9-]+$/).optional(),
  name:z.string().trim().min(1).max(100),
  title:z.string().trim().min(1).max(80),
  subtitle:z.string().trim().max(160),
  footerNote:z.string().trim().max(240),
  showPaymentDetails:z.boolean(),
}).strict();
export type InvoiceTemplate=z.infer<typeof input> & {id:string};
export type InvoicePresentation=Pick<InvoiceTemplate,'title'|'subtitle'|'footerNote'|'showPaymentDetails'>;
export type InvoiceSnapshot={version:1;clinicName:string;address:string;logo:string;presentation:InvoicePresentation};
export const defaultInvoicePresentation:InvoicePresentation={title:'Invoice Receipt',subtitle:'Payment record for clinic services',footerNote:'',showPaymentDetails:true};
const prefix=(owner:string)=>`invoiceTemplate:${owner}:`;
const selectedKey=(owner:string)=>`invoiceTemplateDefault:${owner}`;
function practitioner(user:User){if(user.role!=='practitioner')throw new Error('Only practitioners can manage invoice templates.');}
export async function listInvoiceTemplates(user:User):Promise<InvoiceTemplate[]>{
  if(user.role!=='practitioner')return [];
  const rows=await all<{value:string}>('SELECT value FROM settings WHERE key LIKE ? ORDER BY key',prefix(user.id)+'%');
  return rows.flatMap(row=>{try{const value=input.safeParse(JSON.parse(row.value));return value.success&&value.data.id?[value.data as InvoiceTemplate]:[];}catch{return [];}});
}
export async function defaultInvoiceTemplateId(user:User):Promise<string>{
  if(user.role!=='practitioner')return '';
  return (await one<{value:string}>('SELECT value FROM settings WHERE key=?',selectedKey(user.id)))?.value??'';
}
export async function saveInvoiceTemplate(user:User,payload:unknown){
  practitioner(user);const data=input.parse(payload),templateId=data.id??id('ITP');
  await transaction(async()=>{
    if(data.id){const result=await run('UPDATE settings SET value=? WHERE key=?',JSON.stringify({...data,id:templateId}),prefix(user.id)+templateId);if(!result.changes)throw new Error('Template unavailable.');}
    else await run('INSERT INTO settings(key,value) VALUES (?,?)',prefix(user.id)+templateId,JSON.stringify({...data,id:templateId}));
    await audit(user.id,data.id?'invoice_template.updated':'invoice_template.created',templateId);
  });
  return templateId;
}
export async function deleteInvoiceTemplate(user:User,templateId:string){
  practitioner(user);const parsed=z.string().regex(/^ITP-[a-f0-9-]+$/).parse(templateId);
  await transaction(async()=>{
    const result=await run('DELETE FROM settings WHERE key=?',prefix(user.id)+parsed);if(!result.changes)throw new Error('Template unavailable.');
    await run('DELETE FROM settings WHERE key=? AND value=?',selectedKey(user.id),parsed);
    await audit(user.id,'invoice_template.deleted',parsed);
  });
}
export async function selectDefaultInvoiceTemplate(user:User,templateId:string){
  practitioner(user);const parsed=z.union([z.literal(''),z.string().regex(/^ITP-[a-f0-9-]+$/)]).parse(templateId);
  await transaction(async()=>{
    if(parsed && !await one('SELECT key FROM settings WHERE key=?',prefix(user.id)+parsed))throw new Error('Template unavailable.');
    if(parsed)await run(`INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT ${settingsConflictTarget} DO UPDATE SET value=excluded.value`,selectedKey(user.id),parsed);
    else await run('DELETE FROM settings WHERE key=?',selectedKey(user.id));
    await audit(user.id,'invoice_template.default_selected',parsed||user.id);
  });
}
export async function invoiceSnapshot(practitionerId:string):Promise<InvoiceSnapshot>{
  const rows=await all<{key:string;value:string}>("SELECT key,value FROM settings WHERE key IN (?,?,?)",'clinicName','address',selectedKey(practitionerId));
  const values=Object.fromEntries(rows.map(row=>[row.key,row.value]));
  const clinician=await one<{practitioner_logo:string}>('SELECT practitioner_logo FROM users WHERE id=?',practitionerId);
  let presentation=defaultInvoicePresentation;
  if(values[selectedKey(practitionerId)]){
    const row=await one<{value:string}>('SELECT value FROM settings WHERE key=?',prefix(practitionerId)+values[selectedKey(practitionerId)]);
    if(row){try{const parsed=input.safeParse(JSON.parse(row.value));if(parsed.success)presentation={title:parsed.data.title,subtitle:parsed.data.subtitle,footerNote:parsed.data.footerNote,showPaymentDetails:parsed.data.showPaymentDetails};}catch{}}
  }
  const logo=clinician?.practitioner_logo||`data:image/png;base64,${(await readFile(join(process.cwd(),'public/reports/mindspine-logo.png'))).toString('base64')}`;
  return {version:1,clinicName:values.clinicName||'MindSpine Wellness',address:values.address||'',logo,presentation};
}
export function parseInvoiceSnapshot(value:string|undefined):InvoiceSnapshot|null{
  if(!value)return null;
  try{const parsed=z.object({version:z.literal(1),clinicName:z.string(),address:z.string(),logo:z.string(),presentation:input.pick({title:true,subtitle:true,footerNote:true,showPaymentDetails:true})}).safeParse(JSON.parse(value));return parsed.success?parsed.data:null;}catch{return null;}
}
