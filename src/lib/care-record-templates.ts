import {z} from 'zod';
import {all,audit,id,run,transaction} from './db';
import {authorize} from './domain';
import {evaluationGroups} from './assessment';
import type {User} from './types';

const formType=z.enum(['clinical','physiotherapy','chiropractic']);
const excluded=new Set(['evaluationDate','age','gender','contact','address','profession']);
const allowed=new Set<string>(evaluationGroups.flatMap(group=>group.fields.map(([key])=>key)).filter(key=>!excluded.has(key)));
const templateInput=z.object({
  id:z.string().regex(/^TPL-[a-f0-9-]+$/).optional(),
  name:z.string().trim().min(1).max(100),
  formType,
  notes:z.string().trim().max(10000),
  diagnosis:z.string().trim().max(200),
  plan:z.string().trim().max(10000),
  fields:z.record(z.string(),z.string().trim().max(2000)),
}).strict().superRefine((value,ctx)=>{
  if(value.formType==='clinical' && Object.keys(value.fields).length)ctx.addIssue({code:'custom',path:['fields'],message:'Clinical templates cannot contain evaluation fields.'});
  for(const key of Object.keys(value.fields))if(!allowed.has(key))ctx.addIssue({code:'custom',path:['fields',key],message:'Patient-specific or unknown fields cannot be saved in a template.'});
  if(!value.notes && !value.diagnosis && !value.plan && !Object.values(value.fields).some(Boolean))ctx.addIssue({code:'custom',path:['notes'],message:'Add template content before saving.'});
});
export type CareRecordTemplate=z.infer<typeof templateInput> & {id:string};
const prefix=(userId:string)=>`careRecordTemplate:${userId}:`;
const key=(userId:string,templateId:string)=>prefix(userId)+templateId;
function checkOwner(user:User){authorize(user.role==='practitioner','Only practitioners can manage care record templates.');}
function checkType(user:User,type:z.infer<typeof formType>){authorize(user.specialty==='physiotherapist'?type!=='clinical':type==='clinical','This template form type is unavailable for your specialty.');}
export async function listCareRecordTemplates(user:User):Promise<CareRecordTemplate[]>{
  if(user.role!=='practitioner')return [];
  const rows=await all<{value:string}>("SELECT value FROM settings WHERE key LIKE ? ORDER BY key",prefix(user.id)+'%');
  return rows.flatMap(row=>{try{const result=templateInput.safeParse(JSON.parse(row.value));return result.success&&result.data.id&&(user.specialty==='physiotherapist'?result.data.formType!=='clinical':result.data.formType==='clinical')?[result.data as CareRecordTemplate]:[];}catch{return []}});
}
export async function saveCareRecordTemplate(user:User,payload:unknown){
  checkOwner(user);
  const data=templateInput.parse(payload);
  checkType(user,data.formType);
  const templateId=data.id??id('TPL');
  await transaction(async()=>{
    if(data.id){
      const updated=await run('UPDATE settings SET value=? WHERE key=?',JSON.stringify({...data,id:templateId}),key(user.id,templateId));
      authorize(updated.changes,'Template unavailable.');
    }else await run('INSERT INTO settings(key,value) VALUES (?,?)',key(user.id,templateId),JSON.stringify({...data,id:templateId}));
    await audit(user.id,data.id?'care_template.updated':'care_template.created',templateId);
  });
  return templateId;
}
export async function deleteCareRecordTemplate(user:User,templateId:string){
  checkOwner(user);
  const parsed=z.string().regex(/^TPL-[a-f0-9-]+$/).parse(templateId);
  await transaction(async()=>{
    const removed=await run('DELETE FROM settings WHERE key=?',key(user.id,parsed));
    authorize(removed.changes,'Template unavailable.');
    await audit(user.id,'care_template.deleted',parsed);
  });
}
