import {z} from 'zod';
import {all,one,run,id,audit,transaction} from './db';
import {FieldError} from './field-errors';
import type {User} from './types';

const batch = z.object({
    practitionerId: z.string().trim().min(1),
    slots: z.array(z.object({
        startsAt: z.iso.datetime({error:'Choose a valid appointment date and time.'}),
        durationMinutes: z.coerce.number().refine(n=>Number.isInteger(n)&&n>=15&&n<=1440&&n%15===0, 'Choose a duration of 15–1440 minutes in 15-minute increments.'),
    })).min(1).max(40000),
});


export async function saveAvailability(user:User, payload:unknown) { return savePeriods(user,payload,false); }
export async function saveUnavailability(user:User, payload:unknown) { return savePeriods(user,payload,true); }
async function savePeriods(user:User, payload:unknown, unavailable:boolean) {
    const table = unavailable ? "unavailable_slots" : "slots";
    const {practitionerId,slots} = batch.parse(payload);
    if (!unavailable && slots.some(s=>s.durationMinutes>240)) throw new FieldError('slots','Availability periods cannot exceed 240 minutes.');
    if (slots.some(s=>s.durationMinutes>240 && (Date.parse(s.startsAt)+330*60000)%86400000+s.durationMinutes*60000>86400000)) throw new FieldError('slots','Unavailable periods must end within the selected day. Whole-day blocks must begin at midnight IST.');
    if (user.role !== 'admin' && !(user.role === 'practitioner' && user.id === practitionerId))
        throw new Error('You do not have permission for this action.');
    let preservedAppointments = 0;
    await transaction(async () => {
        if (!await one("SELECT id FROM users WHERE id=? AND role='practitioner' AND active=1", practitionerId))
            throw new FieldError('practitionerId','Clinician not found.');
        const existing = await all<{starts_at:string; duration_minutes:number}>(`SELECT starts_at,duration_minutes FROM ${table} WHERE practitioner_id=?`,practitionerId);
        const requested = slots.map(slot=>({...slot,start:Date.parse(slot.startsAt)})).sort((a,b)=>a.start-b.start);
        const matches = requested.map(slot=>existing.some(row=>Date.parse(row.starts_at)===slot.start && row.duration_minutes===slot.durationMinutes));
        // Replaying the same desired schedule succeeds without rewriting slots or audit events.
        if (matches.every(Boolean) && requested.every((slot,index)=>!index || slot.start>=requested[index-1].start+requested[index-1].durationMinutes*60000)) return;
        const appointments = await all<{starts_at:string; duration_minutes:number}>("SELECT starts_at,duration_minutes FROM appointments WHERE practitioner_id=? AND status!='cancelled'",practitionerId);
        const now = Date.now();
        const starts = new Set<number>();
        let previousEnd = 0;
        for (const slot of requested) {
            const end = slot.start + slot.durationMinutes*60000;
            const when = new Date(slot.start).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'}) + ' IST';
            if (slot.start <= now) throw new FieldError('slots',`${when} is in the past. Choose a future date and time. No periods were saved.`);
            if (slot.start % 900000 !== 0) throw new FieldError('slots',`${when}: choose a start time in 15-minute increments. No periods were saved.`);
            if (starts.has(slot.start)) throw new FieldError('slots',`${when} is duplicated in this selection. Remove the duplicate and save again. No periods were saved.`);
            starts.add(slot.start);
            const intersects = (row:{starts_at:string;duration_minutes:number})=>{
                const start = Date.parse(row.starts_at);
                return start < end && start + row.duration_minutes*60000 > slot.start;
            };
            const wholeDayBlock = unavailable && slot.durationMinutes === 1440;
            if (appointments.some(intersects)) {
                if (!wholeDayBlock) throw new FieldError('slots',`${when} overlaps an existing appointment. Choose another period; the appointment was preserved. No periods were saved.`);
                preservedAppointments += appointments.filter(intersects).length;
            }
            if (existing.some(row=>Date.parse(row.starts_at)===slot.start)) throw new FieldError('slots',`${when} already has a saved period. Remove this duplicate from your selection. No periods were saved.`);
            if (slot.start < previousEnd || existing.some(intersects)) throw new FieldError('slots',`${when} overlaps another period. Adjust its start time or duration. No periods were saved.`);
            previousEnd = end;
        }
        for (const slot of requested)
            await run(`INSERT INTO ${table}(id,practitioner_id,starts_at,duration_minutes) VALUES (?,?,?,?)`,id('SLT'),practitionerId,new Date(slot.start).toISOString(),slot.durationMinutes);
        await audit(user.id,unavailable ? 'schedule.time_blocked' : 'schedule.slot_added',practitionerId);
    });
    return preservedAppointments;
}
