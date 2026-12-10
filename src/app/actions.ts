"use server";
import {savePhysioRecord, deletePhysioRecord} from "@/lib/physio-domain";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireUser, createSession, destroySession } from "@/lib/auth";
import { hashPassword, verifyPassword } from "@/lib/password";
import {saveClinicalNote, addProgressEntry, deleteClinicalNote, deleteProgressEntry} from "@/lib/clinical-notes";
import { authInput, matchesPortal } from "@/lib/auth-input";
import { one, all, run, id, transaction, audit, notify } from "@/lib/db";
import { createManagedUser, authorize, book, changeAppointment, editAppointmentDetails, deleteAppointment, appointmentFor, takeRateLimit, peekRateLimit, clearRateLimit, canAccessPatient, } from "@/lib/domain";
import type { User, Invoice } from "@/lib/types";
import { phoneInput, normalizePhone } from '@/lib/phone';
import {initialPassword} from '@/lib/patient-input';
import {collectFieldErrors, FieldError, type FieldErrors} from '@/lib/field-errors';
import {canonicalPhoneSql} from '@/lib/login-identifiers';
import {saveService} from '@/lib/services';
import {saveAvailability, saveUnavailability} from '@/lib/availability';
const text = z.string().trim().min(1, "This field is required.").max(200, "Must be 200 characters or fewer.");
const email = z
    .email("Enter a valid email address.")
    .max(200, "Must be 200 characters or fewer.")
    .transform((v) => v.toLowerCase());
const password = initialPassword;
const dob = z.string().trim().max(20).optional().default("").refine((v) => !v || new Date(v).getTime() <= Date.now(), "Date of birth cannot be in the future.");
type Result = {
    ok: boolean;
    message: string;
    fieldErrors?: FieldErrors;
};
function failure(error: unknown): Result {
    const fieldErrors = error instanceof z.ZodError ? collectFieldErrors(error.issues)
        : error instanceof FieldError ? {[error.field]: error.message} : {};
    return {ok:false, message:errorMessage(error), ...(Object.keys(fieldErrors).length ? {fieldErrors} : {})};
}
function errorMessage(error: unknown) {
    if (error instanceof z.ZodError)
        return error.issues[0]?.message || "Check your input.";
    if (error instanceof Error &&
        !/SQLITE|constraint|database/i.test(error.message))
        return error.message;
    return "Unable to save. Check your details and try again.";
}
export async function authenticate(payload: unknown): Promise<Result> {
    try {
        const data = authInput.parse(payload);
        const limitKey = "auth:" + data.email;
        await peekRateLimit(limitKey);
        const matches = await all<User & {password:string}>(data.email.startsWith('+')
            ? "SELECT * FROM users WHERE ("+canonicalPhoneSql+")=? AND role='patient'"
            : "SELECT * FROM users WHERE lower(trim(email))=?", data.email);
        authorize(matches.length <= 1, 'Sign-in details are incorrect.');
        const user = matches[0];
        if (data.register && user && user.active === 0) {
            await takeRateLimit(limitKey);
            authorize(false, "We couldn’t sign you in with these details. Contact your clinic administrator for help.");
        }
        if (data.register && !user) {
            password.parse(data.password);
            const name = text.parse(data.name);
            const userId = id("USR");
            await transaction(async () => {
                await run("INSERT INTO users(id,name,email,password,role) VALUES (?,?,?,?,?)", userId, name, data.email, hashPassword(data.password), "patient");
                await audit(userId, "account.registered", userId);
                await notify(userId, "Welcome to MindSpine", "Your care journey starts here. Book your first appointment when you are ready.");
            });
            await createSession(userId);
        }
        else {
            const valid = !!(user && verifyPassword(data.password, user.password) && user.active === 1 && (data.register || matchesPortal(user, data.portal)));
            if (!valid) {
                await takeRateLimit(limitKey);
                authorize(user && verifyPassword(data.password, user.password) && user.active === 1, data.register
                    ? "We couldn’t sign you in with these details. If you already have an account, enter its original password. For a password reset, contact your clinic administrator."
                    : "Sign-in details are incorrect.");
                authorize(false, "This account belongs to a different workspace. Choose the matching sign-in option or contact your clinic administrator.");
            }
            await createSession(user!.id);
            await audit(user!.id, "account.signed_in", user!.id);
        }
        await clearRateLimit(limitKey);
        revalidatePath("/");
        return { ok: true, message: "Signed in." };
    }
    catch (e) {
        return failure(e);
    }
}
async function validatedContactPhone(target: User, input: string) {
    if (input === target.phone) return target.phone;
    if (!input && target.role === 'patient' && !target.email)
        throw new FieldError('phone', 'Keep a phone number on this account so the patient can sign in.');
    if (!input) return '';
    const parsed = phoneInput.safeParse(input);
    if (!parsed.success) throw new FieldError('phone', parsed.error.issues[0].message);
    const contacts = await all<{phone:string}>("SELECT phone FROM users WHERE id<>? AND phone<>'' AND (role='patient' OR role=?)", target.id, target.role);
    if (contacts.some(contact => normalizePhone(contact.phone) === parsed.data))
        throw new FieldError('phone', 'This phone number is already registered.');
    return parsed.data;
}
export async function logout() {
    await destroySession();
    revalidatePath("/");
}
export async function mutate(action: string, payload: unknown): Promise<Result> {
    try {
        const user = await requireUser();
        switch (action) {
            case 'service': { await saveService(user,payload); break; }
            case "book": {
                const d = z
                    .object({
                    slotId: text,
                    patientId: z.string(),
                    service: text,
                    reason: z.string().trim().max(1000),
                })
                    .parse(payload);
                await book(user, d.slotId, d.patientId, d.service, d.reason);
                break;
            }
            case "appointment": {
                const d = z
                    .object({
                    id: text,
                    action: z.enum(["cancel", "reschedule", "complete"]),
                    slotId: z.string().optional(),
                })
                    .parse(payload);
                await changeAppointment(user, d.id, d.action, d.slotId);
                break;
            }
            case "editAppointment": {
                const d = z.object({ id: text, service: text, reason: z.string().trim().max(2000).default("") }).parse(payload);
                await editAppointmentDetails(user, d.id, d.service, d.reason);
                break;
            }
            case "deleteAppointment": {
                const d = z.object({ id: text }).parse(payload);
                await deleteAppointment(user, d.id);
                break;
            }
            case "physio": {
                await savePhysioRecord(user,payload);
                break;
            }
            case "note": {
                await saveClinicalNote(user,payload);
                break;
            }
            case "progressEntry": {
                await addProgressEntry(user,payload);
                break;
            }
            case "publish": {
                authorize(user.role === "practitioner");
                const d = z.object({ id: text }).parse(payload);
                const n = await one<{
                    patient_id: string;
                    practitioner_id: string;
                    published: number;
                }>("SELECT * FROM notes WHERE id=?", d.id);
                authorize(n && n.practitioner_id === user.id && !n.published);
                await transaction(async () => {
                    await run("UPDATE notes SET published=1 WHERE id=?", d.id);
                    await notify(n.patient_id, "Your care report is ready", "A report is now available in your care records.");
                    await audit(user.id, "clinical.published", d.id);
                });
                break;
            }
            case "invoice": {
                const d = z
                    .object({
                    id: text,
                    action: z.enum(["paid", "refunded"]),
                    reference: z.string().trim().min(3).max(200),
                        date: z.iso.date().refine(value => value <= new Date(Date.now()+330*60000).toISOString().slice(0,10), 'Choose a payment date that is not in the future.').optional(),
                })
                    .parse(payload);
                authorize(d.action === "paid" ? user.role === "admin" || user.role === "practitioner" : user.role === "admin");
                await transaction(async () => {
                    const invoice = await one<Invoice>("SELECT * FROM invoices WHERE id=?", d.id);
                    authorize(invoice, "Invoice not found.");
                    authorize(Number.isSafeInteger(invoice.amount) && invoice.amount >= 0, "The invoice amount is invalid.");
                    authorize(d.action === "paid"
                        ? invoice.status === "unpaid"
                        : invoice.status === "paid", "This invoice cannot make that status change.");
                    await run("UPDATE invoices SET status=?,payment_reference=? WHERE id=?", d.action, d.reference, d.id);
                    await audit(user.id, `invoice.offline_${d.action}`, d.id);
                    await notify(invoice.patient_id, "Billing updated", `Your invoice has been marked ${d.action} by the clinic.`);
                });
                break;
            }
            case "read": {
                const d = z.object({ id: z.string() }).parse(payload);
                await run("UPDATE notifications SET is_read=1 WHERE user_id=?" +
                    (d.id ? " AND id=?" : ""), user.id, ...(d.id ? [d.id] : []));
                break;
            }
            case "profile": {
                const d = z
                    .object({
                    name: text,
                    phone: z.string().trim().max(30).optional().default(""),
                    history: z.string().trim().max(5000),
                })
                    .parse(payload);
                await transaction(async () => {
                    await run("UPDATE users SET name=?,phone=?,history=? WHERE id=?", d.name, await validatedContactPhone(user,d.phone), d.history, user.id);
                });
                await audit(user.id, "profile.updated", user.id);
                break;
            }
            case "patientProfile": {
                authorize(user.role === "admin" || user.role === "practitioner");
                const d = z
                    .object({
                    id: text,
                    name: text,
                    phone: z.string().trim().max(30).optional().default(""),
                    date_of_birth: dob,
                    gender: z.string().trim().max(40).optional().default(""),
                    history: z.string().trim().max(5000).optional().default(""),
                    referral_source: z.string().trim().max(100).optional().default(""),
                    avatar: z.string().max(3_000_000).optional().default(""),
                    practitioner_logo: z.string().max(3_000_000).optional().default(""),
                })
                    .parse(payload);
                const target = await one<User>("SELECT * FROM users WHERE id=? AND role='patient' AND active=1", d.id);
                authorize(target, "Patient not found.");
                authorize(user.role === "admin" || await canAccessPatient(user, d.id), "You do not have access to this patient.");
                await transaction(async () => {
                    await run("UPDATE users SET name=?,phone=?,date_of_birth=?,gender=?,history=?,referral_source=? WHERE id=?", d.name, await validatedContactPhone(target,d.phone), d.date_of_birth, d.gender, d.history, d.referral_source, d.id);
                    if (d.avatar === "__REMOVE__")
                        await run("UPDATE users SET avatar='' WHERE id=?", d.id);
                    else if (d.avatar)
                        await run("UPDATE users SET avatar=? WHERE id=?", d.avatar, d.id);
                    await audit(user.id, "patient.updated", d.id);
                });
                break;
            }
            case "password": {
                const d = z
                    .object({ current: z.string().max(15), next: password, confirm: z.string().max(15) })
                    .refine((v) => v.next === v.confirm, { message: "New password and confirmation do not match.", path: ["confirm"] })
                    .parse(payload);
                const u = await one<{
                    password: string;
                }>("SELECT password FROM users WHERE id=?", user.id);
                if (!u || !verifyPassword(d.current,u.password)) throw new FieldError('current','Current password is incorrect.');
                await run("UPDATE users SET password=? WHERE id=?", hashPassword(d.next), user.id);
                await run("DELETE FROM sessions WHERE user_id=?", user.id);
                await createSession(user.id);
                await audit(user.id, "password.changed", user.id);
                break;
            }
            case "user": {
                authorize(user.role === "admin" || user.role === "practitioner");
                const d = z
                    .object({
                    name: text,
                    email: z.union([email, z.literal('')]).optional().default(''),
                    role: z.enum(["patient", "psychologist", "physiotherapist", "admin"]),
                    password: z.string().optional().default(''),
                    portalAccess: z.enum(['on','off']).optional().default('off'),
                    phone: z.string().trim().max(30).optional().default(""),
                    date_of_birth: dob,
                    gender: z.string().trim().max(40).optional().default(""),
                    referral_source: z.string().trim().max(100).optional().default(""),
                    avatar: z.string().max(3_000_000).optional().default(""),
                    practitioner_logo: z.string().max(3_000_000).optional().default(""),
                })
                    .superRefine((value, ctx) => {
                        if (value.role === 'patient' || value.phone) {
                            const phone = phoneInput.safeParse(value.phone);
                            if (!phone.success) ctx.addIssue({code:'custom', path:['phone'], message:phone.error.issues[0].message});
                        }
                        if (value.role !== 'patient' || value.portalAccess === 'on') {
                            const initial = password.safeParse(value.password);
                            if (!initial.success) ctx.addIssue({code:'custom', path:['password'], message:initial.error.issues[0].message});
                        }
                    })
                    .parse(payload);
                await createManagedUser(user,{...d, phone:normalizePhone(d.phone), portalAccess: d.portalAccess === 'on'});
                break;
            }
            case "staffProfile": {
                authorize(user.role === "admin");
                const d = z
                    .object({
                    id: text,
                    name: text,
                    phone: z.string().trim().max(30).optional().default(""),
                    specialty: z.enum(["psychologist", "physiotherapist", ""]).optional().default(""),
                    practitioner_logo: z.string().max(3_000_000).optional().default(""),
                })
                    .parse(payload);
                const target = await one<User>("SELECT * FROM users WHERE id=? AND active=1", d.id);
                authorize(target, "User not found.");
                authorize(target!.role === "admin" || target!.role === "practitioner", "Only clinician and administrator accounts can be edited here.");
                await transaction(async () => {
                    await run("UPDATE users SET name=?,phone=? WHERE id=?", d.name, await validatedContactPhone(target,d.phone), d.id);
                    if (target!.role === "practitioner" && d.specialty)
                        await run("UPDATE users SET specialty=? WHERE id=?", d.specialty, d.id);
                    if (target!.role === "practitioner" && d.practitioner_logo)
                        await run("UPDATE users SET practitioner_logo=? WHERE id=?", d.practitioner_logo, d.id);
                    await audit(user.id, "user.updated", d.id);
                });
                break;
            }
            case "specialty": {
                authorize(user.role === "admin");
                const d = z.object({id:text,specialty:z.enum(["psychologist","physiotherapist"])}).parse(payload);
                await transaction(async () => {
                    authorize(await one("SELECT id FROM users WHERE id=? AND role='practitioner'",d.id),"Clinician not found.");
                    await run("UPDATE users SET specialty=? WHERE id=?",d.specialty,d.id);
                    await audit(user.id,"clinician.specialty_updated",d.id);
                });
                break;
            }
            case "enablePatientAccess": {
                const d = z.object({id:text,password}).parse(payload);
                authorize(user.role === 'admin' || await canAccessPatient(user,d.id));
                const target = await one<{password:string}>("SELECT password FROM users WHERE id=? AND role='patient' AND active=1", d.id);
                authorize(target && target.password === '!portal-disabled', 'Portal access is already enabled or the patient is inactive.');
                await run('UPDATE users SET password=? WHERE id=?',hashPassword(d.password),d.id);
                await audit(user.id,'patient.portal_enabled',d.id);
                break;
            }
            case "resetPassword": {
                authorize(user.role === "admin");
                const d = z.object({ id: text, password }).parse(payload);
                authorize(d.id !== user.id, "Change your own password in Settings.");
                await transaction(async () => {
                    const result = await run("UPDATE users SET password=? WHERE id=? AND password<>?", hashPassword(d.password), d.id, "!portal-disabled");
                    authorize(result.changes, "Account unavailable for password reset. Enable portal access first if it is disabled.");
                    await run("DELETE FROM sessions WHERE user_id=?", d.id);
                    await audit(user.id, "password.reset_by_admin", d.id);
                    await notify(d.id, "Your password was reset", "A clinic administrator reset your password. Contact the clinic if you did not request this.");
                });
                break;
            }
            case "shareRecord": {
                const d = z.object({
                    recordType: z.enum(["note", "physio", "invoice"]),
                    channel: z.enum(["email", "whatsapp"]),
                    id: text,
                    contact: z.string().trim().min(1, "This field is required.").max(200),
                }).refine((v) => v.channel === "email" ? /^\S+@\S+\.\S+$/.test(v.contact) : /^[+]?[0-9 ]{7,20}$/.test(v.contact), { message: "Enter a valid contact detail.", path: ["contact"] }).parse(payload);
                let patientId: string;
                if (d.recordType === "invoice") {
                    const invoice = await one<{ patient_id: string }>("SELECT patient_id FROM invoices WHERE id=?", d.id);
                    authorize(invoice, "Invoice not found.");
                    authorize(user.role === "admin" || user.role === "practitioner" || await canAccessPatient(user, invoice.patient_id), "You do not have access to this invoice.");
                    patientId = invoice.patient_id;
                }
                else {
                    const table = d.recordType === "note" ? "notes" : "physio_records";
                    const record = await one<{ patient_id: string }>(`SELECT patient_id FROM ${table} WHERE id=?`, d.id);
                    authorize(record, "Record not found.");
                    authorize(user.role === "admin" || await canAccessPatient(user, record.patient_id), "You do not have access to this record.");
                    patientId = record.patient_id;
                }
                const label = d.recordType === "note" ? "clinical note" : d.recordType === "physio" ? "physiotherapy record" : "invoice";
                const via = d.channel === "email" ? "email" : "WhatsApp";
                await notify(patientId, `${d.recordType === "invoice" ? "Invoice" : "Care record"} shared via ${via}`, `A PDF copy of your ${label} was sent via ${via} to ${d.contact}.`);
                await audit(user.id, `${d.recordType}.shared_${d.channel}`, d.id);
                break;
            }
            case "deleteNote": {
                const d = z.object({ id: text }).parse(payload);
                await deleteClinicalNote(user, d.id);
                break;
            }
            case "deleteProgressEntry": {
                const d = z.object({ noteId: text, index: z.number().int().min(0) }).parse(payload);
                await deleteProgressEntry(user, d.noteId, d.index);
                break;
            }
            case "deletePhysioRecord": {
                const d = z.object({ id: text }).parse(payload);
                await deletePhysioRecord(user, d.id);
                break;
            }
            case "deletePatient": {
                authorize(user.role === "admin" || user.role === "practitioner");
                const d = z.object({ id: text }).parse(payload);
                const target = await one<User>("SELECT * FROM users WHERE id=? AND role='patient'", d.id);
                authorize(target, "Patient not found.");
                await transaction(async () => {
                    const future = await all<{ id: string; practitioner_id: string }>("SELECT id,practitioner_id FROM appointments WHERE patient_id=? AND status='confirmed' AND starts_at>?", d.id, new Date().toISOString());
                    for (const a of future) {
                        await run("UPDATE appointments SET status='cancelled' WHERE id=?", a.id);
                        await run("UPDATE invoices SET status='void' WHERE appointment_id=? AND status='unpaid'", a.id);
                        await notify(a.practitioner_id, "Schedule updated", "An appointment has been cancelled because the patient was removed.");
                    }
                    await run("UPDATE users SET active=0 WHERE id=?", d.id);
                    await run("DELETE FROM sessions WHERE user_id=?", d.id);
                    await audit(user.id, "patient.deleted", d.id);
                });
                break;
            }
            case "toggleUser": {
                authorize(user.role === "admin");
                const d = z.object({ id: text }).parse(payload);
                authorize(d.id !== user.id, "You cannot deactivate your own account.");
                const target = await one<User>("SELECT * FROM users WHERE id=?", d.id);
                authorize(target, "User not found.");
                await transaction(async () => {
                    await run("UPDATE users SET active=1-active WHERE id=?", d.id);
                    await run("DELETE FROM sessions WHERE user_id=?", d.id);
                    await audit(user.id, "user.status_changed", d.id);
                });
                break;
            }
            case "deleteStaffUser": {
                authorize(user.role === "admin");
                const d = z.object({ id: text }).parse(payload);
                authorize(d.id !== user.id, "You cannot delete your own account.");
                const target = await one<User>("SELECT * FROM users WHERE id=? AND (role='practitioner' OR role='admin')", d.id);
                authorize(target, "User not found.");
                await transaction(async () => {
                    if (target!.role === "practitioner") {
                        const future = await all<{ id: string; patient_id: string }>("SELECT id,patient_id FROM appointments WHERE practitioner_id=? AND status='confirmed' AND starts_at>?", d.id, new Date().toISOString());
                        for (const a of future) {
                            await run("UPDATE appointments SET status='cancelled' WHERE id=?", a.id);
                            await run("UPDATE invoices SET status='void' WHERE appointment_id=? AND status='unpaid'", a.id);
                            await notify(a.patient_id, "Schedule updated", "Your appointment has been cancelled because the clinician is no longer available.");
                        }
                        await run("DELETE FROM slots WHERE practitioner_id=?", d.id);
                    }
                    await run("UPDATE users SET active=0 WHERE id=?", d.id);
                    await run("DELETE FROM sessions WHERE user_id=?", d.id);
                    await audit(user.id, "user.deleted", d.id);
                });
                break;
            }
            case "slot":
            case "slots": {
                await saveAvailability(user, action === "slot" ? {
                    practitionerId: (payload as {practitionerId?:string})?.practitionerId,
                    slots: [payload],
                } : payload);
                break;
            }
            case "blockTime":
            case "blockTimes": {
                await saveUnavailability(user, action === "blockTime" ? {
                    practitionerId: (payload as {practitionerId?:string})?.practitionerId,
                    slots: [payload],
                } : payload);
                break;
            }
            case "deleteSlot":
            case "unblockTime": {
                authorize(user.role !== "patient");
                const d = z.object({ id: text }).parse(payload);
                await transaction(async () => {
                    const slot = await one<{
                        practitioner_id: string;
                        starts_at: string;
                    }>(`SELECT * FROM ${action === "deleteSlot" ? "slots" : "unavailable_slots"} WHERE id=?`, d.id);
                    authorize(slot && (user.role === "admin" || slot.practitioner_id === user.id));
                    if (action === "deleteSlot") authorize(!await one("SELECT id FROM appointments WHERE practitioner_id=? AND starts_at=? AND status!='cancelled'", slot.practitioner_id, slot.starts_at), "This slot has an appointment and cannot be removed. Keep the slot or reschedule the appointment first.");
                    await run(`DELETE FROM ${action === "deleteSlot" ? "slots" : "unavailable_slots"} WHERE id=?`, d.id);
                    await audit(user.id, action === "deleteSlot" ? "schedule.slot_removed" : "schedule.time_unblocked", d.id);
                });
                break;
            }
            case "settings": {
                authorize(user.role === "admin");
                const d = z
                    .object({
                    clinicName: text,
                    address: text,
                    cancellationHours: z.coerce.number().int().min(0).max(168),
                })
                    .parse(payload);
                await transaction(async () => {
                    for (const [key, value] of Object.entries(d))
                        await run("UPDATE settings SET value=? WHERE key=?", String(value), key);
                    await audit(user.id, "settings.updated", "clinic");
                });
                break;
            }
            default:
                throw new Error("Unknown action.");
        }
        revalidatePath("/");
        const messages: Record<string, string> = {
            book: "Appointment booked successfully.",
            appointment: "Appointment updated successfully.",
            editAppointment: "Appointment details updated.",
            deleteAppointment: "Appointment deleted.",
            slot: "Availability saved successfully.",
            slots: "Availability saved successfully.",
            deleteSlot: "Availability slot removed.",
            blockTime: "Time marked unavailable.",
            unblockTime: "Time is available for booking again.",
            note: "Clinical note saved.",
            physio: "Record saved.",
            progressEntry: "Progress entry saved.",
            publish: "Record shared with patient.",
            shareRecord: (payload as { channel?: string })?.channel === "whatsapp" ? "Sent to the patient via WhatsApp." : "Emailed to the patient.",
            deleteNote: "Clinical note deleted.",
            deleteProgressEntry: "Progress entry deleted.",
            deletePhysioRecord: "Record deleted.",
            user: "Account created successfully.",
            patientProfile: "Patient profile updated.",
            deletePatient: "Patient removed.",
            profile: "Profile updated successfully.",
            password: "Password updated successfully.",
            invoice: "Payment recorded successfully.",
            resetPassword: "Password reset successfully.",
            settings: "Clinic settings saved.",
            read: "Notifications updated.",
            specialty: "Specialty updated.",
            toggleUser: "Account status updated.",
        };
        return { ok: true, message: messages[action] || "Changes saved successfully." };
    }
    catch (e) {
        return failure(e);
    }
}
