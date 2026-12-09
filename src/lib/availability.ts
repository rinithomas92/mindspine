import {z} from 'zod';
import {all,one,run,id,audit,transaction} from './db';
import {FieldError} from './field-errors';
import type {User} from './types';

const batch = z.object({
    practitionerId: z.string().trim().min(1),
    slots: z.array(z.object({
        startsAt: z.iso.datetime(),
        durationMinutes: z.coerce.number().int().min(15).max(240).refine(n=>n%15===0),
    })).min(1).max(40000),
});


export async function saveAvailability(user:User, payload:unknown) { return savePeriods(user,payload,false); }
export async function saveUnavailability(user:User, payload:unknown) { return savePeriods(user,payload,true); }
async function savePeriods(user:User, payload:unknown, unavailable:boolean) {
    const table = unavailable ? "unavailable_slots" : "slots";
    const {practitionerId,slots} = batch.parse(payload);
    if (user.role !== 'admin' && !(user.role === 'practitioner' && user.id === practitionerId))
        throw new Error('You do not have permission for this action.');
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
        let previousEnd = 0;
        for (const slot of requested) {
            const end = slot.start + slot.durationMinutes*60000;
            if (slot.start <= now || slot.start % 900000 !== 0)
                throw new FieldError('slots','Choose future start times in 15-minute increments.');
            if (slot.start < previousEnd || [...existing,...appointments].some(row=>{
                const start = Date.parse(row.starts_at);
                return start < end && start + row.duration_minutes*60000 > slot.start;
            })) throw new FieldError('slots',`Slot at ${new Date(slot.start).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})} IST overlaps another slot or booking. No slots were saved.`);
            previousEnd = end;
        }
        for (const slot of requested)
            await run(`INSERT INTO ${table}(id,practitioner_id,starts_at,duration_minutes) VALUES (?,?,?,?)`,id('SLT'),practitionerId,new Date(slot.start).toISOString(),slot.durationMinutes);
        await audit(user.id,unavailable ? 'schedule.time_blocked' : 'schedule.slot_added',practitionerId);
    });
}
