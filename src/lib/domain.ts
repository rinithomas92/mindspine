import { resolveBookingSlot } from "./scheduling";
import { all, one, run, transaction, id, audit, notify, rateLimitConflict } from "./db";
import { clinicalMode } from "./clinical-access";
import { hashPassword } from "./password";
import { phoneInput, normalizePhone } from './phone';
import {resolveService} from './services';
import {invoiceSnapshot} from './invoice-templates';
import {FieldError} from './field-errors';
import {initialPassword} from './patient-input';
import type { User, Appointment, Invoice } from "./types";
export {SERVICES} from './services';
export function authorize(condition: unknown, message = "You do not have permission for this action."): asserts condition {
    if (!condition)
        throw new Error(message);
}
export const patientsInCare = "SELECT patient_id FROM care_links WHERE clinician_id=?";

export async function canAccessPatient(user: User, patientId: string) {
    return user.role === "patient"
        ? user.id === patientId
        : user.role === "practitioner" &&
            !!await one(patientsInCare + " AND patient_id=?", user.id, patientId);
}
export async function setDocumentRelease(user: User, documentId: string, published: boolean) {
    authorize(clinicalMode && user.role === "practitioner");
    await transaction(async () => {
        const file = await one<{ patient_id: string; uploaded_by: string }>(
            "SELECT patient_id,uploaded_by FROM files WHERE id=? AND published=?", documentId, Number(!published));
        authorize(file && file.uploaded_by === user.id && await canAccessPatient(user, file.patient_id), "Document unavailable.");
        await run("UPDATE files SET published=? WHERE id=?", Number(published), documentId);
        await audit(user.id, published ? "file.released" : "file.withdrawn", documentId);
        if (published) await notify(file.patient_id, "A document is available", "View the document in your patient portal.");
    });
}

export async function appointmentFor(user: User, appointmentId: string) {
    const a = await one<Appointment>("SELECT * FROM appointments WHERE id=?", appointmentId);
    authorize(a, "Appointment not found.");
    authorize(user.role === "admin" ||
        (user.role === "patient"
            ? a.patient_id === user.id
            : a.practitioner_id === user.id));
    return a;
}
export async function book(user: User, slotId: string, patientId: string, serviceName: string, reason: string) {
    if (user.role === "patient")
        patientId = user.id;
    return await transaction(async () => {
        if (user.role === "practitioner" && !await canAccessPatient(user, patientId))
            throw new FieldError("patientId", "Select a patient in your care.");
        if (!await one("SELECT id FROM users WHERE id=? AND role=? AND active=1", patientId, "patient"))
            throw new FieldError("patientId", "Select an active patient.");
        const slot = await resolveBookingSlot(slotId ?? "");
        if (!(slot)) throw new FieldError("slotId", "Your selected time is no longer available. Refresh the calendar and choose another date and time.");
        const service = await resolveService(slot.practitioner_id,serviceName);
        authorize(user.role !== "practitioner" || slot.practitioner_id === user.id);
        if (!(new Date(slot.starts_at).getTime() > Date.now())) throw new FieldError("slotId", "Choose a future appointment.");
        const slotEnd = new Date(slot.starts_at).getTime() + slot.duration_minutes * 60000;
        const conflicts = await all<{ starts_at: string; duration_minutes: number }>("SELECT starts_at,duration_minutes FROM appointments WHERE status!='cancelled' AND (practitioner_id=? OR patient_id=?)", slot.practitioner_id, patientId);
        if (conflicts.some((a) => new Date(a.starts_at).getTime() < slotEnd && new Date(a.starts_at).getTime() + a.duration_minutes * 60000 > new Date(slot.starts_at).getTime())) throw new FieldError("slotId", `${new Date(slot.starts_at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})} IST is already booked or overlaps an existing appointment for this patient or clinician. Refresh the calendar and choose another time.`);
        const appointmentId = id("APT");
        await run("INSERT INTO appointments(id,patient_id,practitioner_id,starts_at,duration_minutes,service,reason,amount) VALUES (?,?,?,?,?,?,?,?)", appointmentId, patientId, slot.practitioner_id, slot.starts_at, slot.duration_minutes, service.name, reason, service.amount);
        await run("INSERT INTO invoices(id,patient_id,appointment_id,amount,presentation_snapshot) VALUES (?,?,?,?,?)", id("INV"), patientId, appointmentId, service.amount, JSON.stringify(await invoiceSnapshot(slot.practitioner_id)));
        if (user.role === "patient" || user.role === "admin")
            await run("INSERT INTO care_links(patient_id,clinician_id) VALUES (?,?) ON CONFLICT DO NOTHING", patientId, slot.practitioner_id);
        await notify(patientId, "Appointment confirmed", `Your ${service.name.toLowerCase()} is booked. Payment can be made at the clinic.`);
        await notify(slot.practitioner_id, "New appointment", `A ${service.name.toLowerCase()} has been added to your schedule.`);
        await audit(user.id, "appointment.created", appointmentId);
        return appointmentId;
    });
}
export async function changeAppointment(user: User, appointmentId: string, action: "cancel" | "reschedule" | "complete", slotId?: string) {
    return await transaction(async () => {
        const a = await appointmentFor(user, appointmentId);
        authorize(action === "reschedule" ? a.status !== "completed" : a.status === "confirmed", action === "reschedule" ? "Completed appointments cannot be rescheduled." : "Only confirmed appointments can be changed.");
        if (action !== "cancel")
            authorize(!await one("SELECT id FROM invoices WHERE appointment_id=? AND status='refunded'", a.id),
                "A refunded visit cannot be completed or rescheduled. Book a new appointment.");
        if (action === "complete") {
            authorize(user.role !== "patient");
            authorize(new Date(a.starts_at).getTime() <= Date.now(), "A future appointment cannot be completed.");
            await run("UPDATE appointments SET status='completed',updated_at=CURRENT_TIMESTAMP WHERE id=?", a.id);
        }
        else {
            const hours = Number((await one<{
                value: string;
            }>("SELECT value FROM settings WHERE key='cancellationHours'"))?.value ?? 24);
            authorize(user.role !== "patient" ||
                new Date(a.starts_at).getTime() - Date.now() >= hours * 3600000, `Changes require at least ${hours} hours notice. Please contact the clinic.`);
            if (action === "cancel") {
                await run("UPDATE appointments SET status='cancelled',updated_at=CURRENT_TIMESTAMP WHERE id=?", a.id);
                await run("UPDATE invoices SET status='void' WHERE appointment_id=? AND status='unpaid'", a.id);
            }
            else {
                const slot = await resolveBookingSlot(slotId ?? "");
                if (!slot) throw new FieldError("slotId", "Your selected rescheduling time is no longer available. Refresh the calendar and choose another date and time.");
                if (!(slot && slot.practitioner_id === a.practitioner_id)) throw new FieldError("slotId", "Choose a slot with the same practitioner.");
                if (!(new Date(slot.starts_at).getTime() > Date.now())) throw new FieldError("slotId", "Choose a future slot.");
                const slotEnd = new Date(slot.starts_at).getTime() + slot.duration_minutes * 60000;
                const conflicts = await all<{ starts_at: string; duration_minutes: number }>("SELECT starts_at,duration_minutes FROM appointments WHERE status!='cancelled' AND id!=? AND (practitioner_id=? OR patient_id=?)", a.id, a.practitioner_id, a.patient_id);
                if (conflicts.some((x) => new Date(x.starts_at).getTime() < slotEnd && new Date(x.starts_at).getTime() + x.duration_minutes * 60000 > new Date(slot.starts_at).getTime())) throw new FieldError("slotId", `${new Date(slot.starts_at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})} IST overlaps an existing appointment for this patient or clinician. Choose another time. Your original appointment was preserved.`);
                await run("UPDATE appointments SET starts_at=?,duration_minutes=?,status='confirmed',updated_at=CURRENT_TIMESTAMP WHERE id=?", slot.starts_at, slot.duration_minutes, a.id);
                if (a.status === "cancelled")
                    await run("UPDATE invoices SET status='unpaid' WHERE appointment_id=? AND status='void'", a.id);
            }
            await notify(a.patient_id, action === "cancel"
                ? "Appointment cancelled"
                : "Appointment rescheduled", action === "cancel"
                ? "Your appointment has been cancelled. Any paid amount will be reviewed separately by the clinic."
                : "Your appointment time has been updated. Open appointments to see the new time.");
            await notify(a.practitioner_id, "Schedule updated", `An appointment has been ${action === "cancel" ? "cancelled" : "rescheduled"}.`);
        }
        await audit(user.id, `appointment.${action}`, a.id);
    });
}
export async function editAppointmentDetails(user: User, appointmentId: string, serviceName: string, reason: string) {
    return await transaction(async () => {
        authorize(user.role !== "patient", "Only clinic staff can edit appointment details.");
        const a = await appointmentFor(user, appointmentId);
        authorize(a.status === "confirmed", "Only confirmed appointments can be edited.");
        const service = serviceName === a.service ? {name:a.service,amount:a.amount} : await resolveService(a.practitioner_id,serviceName);
        if (service.name !== a.service || service.amount !== a.amount)
            authorize(!await one("SELECT id FROM invoices WHERE appointment_id=? AND status IN ('paid','refunded')", a.id),
                "The service and fee are fixed once payment is recorded.");
        await run("UPDATE appointments SET service=?,reason=?,amount=?,updated_at=CURRENT_TIMESTAMP WHERE id=?", service.name, reason, service.amount, a.id);
        await run("UPDATE invoices SET amount=? WHERE appointment_id=? AND status='unpaid'", service.amount, a.id);
        await notify(a.patient_id, "Appointment updated", "Details for your upcoming appointment have been updated by the clinic.");
        await audit(user.id, "appointment.edited", a.id);
    });
}
export async function deleteAppointment(user: User, appointmentId: string) {
    return await transaction(async () => {
        authorize(user.role !== "patient", "Only clinic staff can delete appointments.");
        const a = await appointmentFor(user, appointmentId);
        authorize(a.status !== "completed", "Completed appointments cannot be deleted.");
        authorize(!await one("SELECT id FROM notes WHERE appointment_id=?", a.id), "This appointment has clinical notes linked to it and cannot be deleted.");
        const invoice = await one<{ status: string }>("SELECT status FROM invoices WHERE appointment_id=?", a.id);
        authorize(!invoice || !["paid", "refunded"].includes(invoice.status), "This appointment has a settled invoice and cannot be deleted.");
        await run("DELETE FROM invoices WHERE appointment_id=?", a.id);
        await run("DELETE FROM appointments WHERE id=?", a.id);
        await audit(user.id, "appointment.deleted", a.id);
    });
}
// Invoice queries join invoices i to their appointment a.
export function invoiceScope(user: User): { filter: string; args: string[] } {
    if (user.role === "admin") return { filter: "1=1", args: [] };
    if (user.role === "patient") return { filter: "i.patient_id=?", args: [user.id] };
    if (user.role === "practitioner" && user.specialty === "physiotherapist")
        return { filter: "a.practitioner_id=?", args: [user.id] };
    return { filter: "1=0", args: [] };
}

export async function updateInvoice(user: User, invoiceId: string, action: "paid" | "refunded", reference: string, date?: string) {
    authorize(user.role === "admin" || (
        action === "paid" && user.role === "practitioner" && user.specialty === "physiotherapist"
    ));
    const { filter, args } = invoiceScope(user);
    await transaction(async () => {
        const invoice = await one<Invoice>(`SELECT i.* FROM invoices i JOIN appointments a ON a.id=i.appointment_id WHERE i.id=? AND ${filter}`, invoiceId, ...args);
        authorize(invoice, "Invoice not found.");
        authorize(Number.isSafeInteger(invoice.amount) && invoice.amount >= 0, "The invoice amount is invalid.");
        authorize(invoice.status === (action === "paid" ? "unpaid" : "paid"), "This invoice cannot make that status change.");
        if (action === "refunded")
            authorize(await one("SELECT id FROM appointments WHERE id=? AND status IN ('cancelled','completed')", invoice.appointment_id),
                "Cancel or complete the appointment before recording a full refund.");
        if (clinicalMode) {
            authorize(date, "Enter the payment or refund date.");
            if (action === "paid")
                await run("UPDATE invoices SET status=?,payment_reference=?,payment_date=? WHERE id=?", action, reference, date, invoice.id);
            else {
                authorize(!invoice.payment_date || date >= invoice.payment_date, "The refund date cannot precede the payment date.");
                await run("UPDATE invoices SET status=?,refund_reference=?,refund_date=? WHERE id=?", action, reference, date, invoice.id);
            }
        } else {
            await run("UPDATE invoices SET status=?,payment_reference=? WHERE id=?", action, reference, invoice.id);
        }
        await audit(user.id, `invoice.offline_${action}`, invoice.id);
        await notify(invoice.patient_id, "Billing updated", `Your invoice has been marked ${action} by the clinic.`);
    });
}

export async function deactivatePatient(user: User, patientId: string) {
    authorize(user.role === "admin");
    await transaction(async () => {
        authorize(await one("SELECT id FROM users WHERE id=? AND role='patient'", patientId), "Patient not found.");
        const future = await all<{ id: string; practitioner_id: string }>("SELECT id,practitioner_id FROM appointments WHERE patient_id=? AND status='confirmed' AND starts_at>?", patientId, new Date().toISOString());
        for (const a of future) {
            await run("UPDATE appointments SET status='cancelled' WHERE id=?", a.id);
            await run("UPDATE invoices SET status='void' WHERE appointment_id=? AND status='unpaid'", a.id);
            await notify(a.practitioner_id, "Schedule updated", "An appointment has been cancelled because the patient was removed.");
        }
        await run("UPDATE users SET active=0 WHERE id=?", patientId);
        await run("DELETE FROM sessions WHERE user_id=?", patientId);
        await audit(user.id, "patient.deleted", patientId);
    });
}

export async function takeRateLimit(key: string) {
    const now = Date.now();
    const result = await one<{attempts:number}>(`INSERT INTO rate_limits(key,attempts,"window") VALUES (?,1,?)
      ON CONFLICT(${rateLimitConflict}) DO UPDATE SET
      attempts=CASE WHEN rate_limits."window" <= ? THEN 1 ELSE rate_limits.attempts+1 END,
      "window"=CASE WHEN rate_limits."window" <= ? THEN excluded."window" ELSE rate_limits."window" END
      RETURNING attempts`, key, now, now-15*60*1000, now-15*60*1000);
    authorize(result && result.attempts<=10, "Too many attempts. Please try again in 15 minutes.");
}
export async function peekRateLimit(key: string) {
    const row = await one<{ attempts: number; window: number }>(`SELECT attempts,"window" FROM rate_limits WHERE key=?`, key);
    authorize(!row || row.window <= Date.now() - 15 * 60 * 1000 || row.attempts <= 10, "Too many attempts. Please try again in 15 minutes.");
}
export async function clearRateLimit(key: string) {
    await run("DELETE FROM rate_limits WHERE key=?", key);
}
export async function settings() {
    const values = Object.fromEntries((await all<{
        key: string;
        value: string;
    }>("SELECT * FROM settings")).map((r) => [
        r.key,
        r.value,
    ]));
    if (values.address === "Indiranagar, Bengaluru") values.address = "Pune, Maharashtra";
    return values;
}

export async function createManagedUser(actor: User, d: {name:string;email:string;role:'patient'|'psychologist'|'physiotherapist'|'admin';password:string;portalAccess?:boolean;phone:string;date_of_birth?:string;gender?:string;referral_source?:string;avatar?:string;practitioner_logo?:string}) {
    if (d.role === 'patient') d = {...d, phone: phoneInput.parse(d.phone)};
    else authorize(d.email, 'Email is required for staff accounts.');
    if (!clinicalMode && d.role !== 'patient') initialPassword.parse(d.password);
    authorize(actor.role === 'admin' || (actor.role === 'practitioner' && d.role === 'patient'), 'Only administrators can add staff. Clinicians may add patients.');
    return transaction(async () => {
        if (d.phone) {
            const contacts = await all<{phone:string}>("SELECT phone FROM users WHERE phone<>'' AND role=?", d.role === 'patient' ? 'patient' : d.role === 'admin' ? 'admin' : 'practitioner');
            if (contacts.some(contact => normalizePhone(contact.phone) === d.phone)) throw new FieldError('phone', 'This phone number is already registered.');
        }
        const existing=await one<{active:number}>('SELECT active FROM users WHERE email=?', d.email);
        if (existing) throw new FieldError('email', existing.active===0
            ? 'This email belongs to a previously removed account. Contact an administrator to reactivate it instead of creating a new one.'
            : 'This email is already registered. Contact an administrator to manage the existing account.');
        const userId=id('USR');
        const clinical=['psychologist','physiotherapist'].includes(d.role);
        const storedPassword = clinicalMode || (d.role === 'patient' && !d.portalAccess) ? '!portal-disabled' : d.role === 'patient' ? `!phonehash:${hashPassword(d.phone)}` : hashPassword(d.password);
        await run('INSERT INTO users(id,name,email,role,password,phone,date_of_birth,gender,referral_source,specialty,avatar,practitioner_logo) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',userId,d.name,d.email || null,clinical?'practitioner':d.role,storedPassword,d.phone,d.date_of_birth ?? '',d.gender ?? '',d.referral_source ?? '',clinical?d.role:'',d.avatar ?? '',clinical ? (d.practitioner_logo ?? '') : '');
        if(actor.role==='practitioner')await run('INSERT INTO care_links(patient_id,clinician_id) VALUES (?,?)',userId,actor.id);
        await audit(actor.id,'user.created',userId);
        return userId;
    });
}
