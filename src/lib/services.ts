import {z} from 'zod';
import {FieldError} from './field-errors';
import {all,one,run,id,transaction,audit} from './db';
import type {User} from './types';

export type Service = {id:string; practitioner_id:string; name:string; amount:number; active:number};
export const SERVICES = [
  {name:'Physiotherapy session',amount:100000,duration:60},
  {name:'Initial consultation',amount:150000,duration:60},
  {name:'Chiropractic adjustment',amount:100000,duration:60},
  {name:'Progress review',amount:80000,duration:60},
];
export async function ensureServices(practitionerId:string) {
  await transaction(async()=>{
    const inserted=await all<{practitioner_id:string}>('INSERT INTO service_catalogs(practitioner_id) VALUES (?) ON CONFLICT(practitioner_id) DO NOTHING RETURNING practitioner_id',practitionerId);
    if(inserted.length) for(const {name,amount} of SERVICES) await run('INSERT INTO services(id,practitioner_id,name,amount,active) VALUES (?,?,?,?,1)',id('SVC'),practitionerId,name,amount);
  });
}
export async function resolveService(practitionerId:string, selection:string) {
  await ensureServices(practitionerId);
  const service=await one<Service>('SELECT * FROM services WHERE practitioner_id=? AND active=1 AND (id=? OR name=?)',practitionerId,selection,selection);
  if(!service)throw new FieldError('service','Select an active appointment type for this clinician.');
  return service;
}
export async function saveService(actor:User,payload:unknown) {
  const d=z.object({id:z.string().optional(), practitionerId:z.string().min(1),name:z.string().trim().min(1).max(100),fee:z.preprocess(value=>value === null || (typeof value === "string" && !value.trim()) ? undefined : value,z.coerce.number().finite().min(0).max(1000000).refine(n=>Math.abs(n*100-Math.round(n*100))<0.000001,'Use no more than two decimal places.')),active:z.boolean()}).parse(payload);
  if(actor.role!=='admin' && !(actor.role==='practitioner' && actor.id===d.practitionerId))throw new Error('You cannot manage this clinician’s appointment types.');
  if(!await one("SELECT id FROM users WHERE id=? AND role='practitioner' AND active=1",d.practitionerId))throw new Error('Clinician not found.');
  await ensureServices(d.practitionerId);
  await transaction(async()=>{
    if(d.id && !await one('SELECT id FROM services WHERE id=? AND practitioner_id=?',d.id,d.practitionerId))throw new Error('Appointment type not found for this clinician.');
    if(await one('SELECT id FROM services WHERE practitioner_id=? AND lower(name)=lower(?) AND id<>?',d.practitionerId,d.name,d.id || ''))throw new FieldError('name','An appointment type with this name already exists.');
    if(d.id)await run('UPDATE services SET name=?,amount=?,active=? WHERE id=? AND practitioner_id=?',d.name,Math.round(d.fee*100),Number(d.active),d.id,d.practitionerId);
    else await run('INSERT INTO services(id,practitioner_id,name,amount,active) VALUES (?,?,?,?,?)',id('SVC'),d.practitionerId,d.name,Math.round(d.fee*100),Number(d.active));
    await audit(actor.id,'service.saved',d.practitionerId);
  });
}
