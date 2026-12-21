"use server";
import {savePhysioRecord, deletePhysioRecord, withdrawPhysioRecord} from "@/lib/physio-domain";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { currentUser, createSession, destroySession } from "@/lib/auth";
import { hashPassword, verifyPassword } from "@/lib/password";
import {saveClinicalNote, addProgressEntry, deleteClinicalNote, deleteProgressEntry} from "@/lib/clinical-notes";
import { authInput, matchesPortal } from "@/lib/auth-input";
import { one, all, run, id, transaction, audit, notify, settingsConflictTarget } from "@/lib/db";
import { createManagedUser, authorize, book, changeAppointment, editAppointmentDetails, deleteAppointment, deactivatePatient, updateInvoice, setDocumentRelease, takeRateLimit, peekRateLimit, clearRateLimit, canAccessPatient, } from "@/lib/domain";
import type { User } from "@/lib/types";
import { phoneInput, normalizePhone } from '@/lib/phone';
import {initialPassword} from '@/lib/patient-input';
import {collectFieldErrors, FieldError, type FieldErrors} from '@/lib/field-errors';
import {canonicalPhoneSql} from '@/lib/login-identifiers';
import {saveService} from '@/lib/services';
import {saveCareRecordTemplate,deleteCareRecordTemplate} from '@/lib/care-record-templates';
import {saveInvoiceTemplate,deleteInvoiceTemplate,selectDefaultInvoiceTemplate} from '@/lib/invoice-templates';
import { clinicalMode, demoAccountSql, issueAccessCode, redeemAccessCode, setupInput, codeInput } from "@/lib/clinical-access";
import { isInlineImage, maxInlineImageBytes } from "@/lib/upload-input";
import {saveAvailability, saveUnavailability} from '@/lib/availability';
const text = z.string().trim().min(1, "This field is required.").max(200, "Must be 200 characters or fewer.");
const email = z
    .email("Enter a valid email address.")
    .max(200, "Must be 200 characters or fewer.")
    .transform((v) => v.toLowerCase());
const inlineImage = z.string().max(maxInlineImageBytes * 4 / 3 + 32)
    .refine(value => !value || isInlineImage(value), "Choose a valid PNG or JPEG up to 1.5 MB.");
const password = initialPassword;
const dob = z.union([z.literal(""), z.iso.date().refine(v => v <= new Date().toISOString().slice(0,10), "Date of birth cannot be in the future.")]).optional().default("");
type Result = {
    ok: boolean;
    message: string;
    fieldErrors?: FieldErrors;
    accessCode?: string;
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
        authorize(!clinicalMode || !data.register, "Ask your clinic for an account setup code.");
        const clinicFilter = clinicalMode ? ` AND NOT ${demoAccountSql}` : "";
        const limitKey = "auth:" + data.email;
        if (clinicalMode) await takeRateLimit(limitKey);
        else await peekRateLimit(limitKey);
        const matches = await all<User & {password:string}>((data.email.startsWith('+')
            ? "SELECT * FROM users WHERE ("+canonicalPhoneSql+")=? AND role='patient'"
            : "SELECT * FROM users WHERE lower(trim(email))=?") + clinicFilter, data.email);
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
            const passwordHash = hashPassword(data.password);
            await transaction(async () => {
                await run("INSERT INTO users(id,name,email,password,role) VALUES (?,?,?,?,?)", userId, name, data.email, passwordHash, "patient");
                await audit(userId, "account.registered", userId);
                await notify(userId, "Welcome to MindSpine", "Your care journey starts here. Book your first appointment when you are ready.");
            });
            await createSession(userId, passwordHash);
        }
        else {
            const valid = !!(user && verifyPassword(data.password, user.password) && user.active === 1 && (data.register || matchesPortal(user, data.portal)));
            if (!valid) {
                if (!clinicalMode) await takeRateLimit(limitKey);
                authorize(user && verifyPassword(data.password, user.password) && user.active === 1, data.register
                    ? "We couldn’t sign you in with these details. If you already have an account, enter its original password. For a password reset, contact your clinic administrator."
                    : "Sign-in details are incorrect.");
                authorize(false, "This account belongs to a different workspace. Choose the matching sign-in option or contact your clinic administrator.");
            }
            await createSession(user!.id, user!.password);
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
export async function claimClinicAccess(payload: unknown): Promise<Result> {
    try {
        const input = (clinicalMode ? setupInput : codeInput).parse(payload);
        const key = "setup:" + input.email;
        await takeRateLimit(key);
        const credential = await redeemAccessCode(input);
        if (!credential) return { ok: false, message: "The code is invalid or expired. Contact your clinic for a new code." };
        await clearRateLimit(key);
        await createSession(credential.userId, credential.passwordHash);
        revalidatePath("/");
        return { ok: true, message: "Account access is ready." };
    } catch (error) {
        return failure(error);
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
        const user = await currentUser(true);
        authorize(user, "Please sign in to continue.");
        authorize(!user.must_change_password || action === "password", "Change your password before continuing.");
        switch (action) {
            case 'service': { await saveService(user,payload); break; }
            case 'careTemplate': { await saveCareRecordTemplate(user,payload); break; }
            case 'deleteCareTemplate': { await deleteCareRecordTemplate(user,z.object({id:z.string()}).parse(payload).id); break; }
            case 'invoiceTemplate': { await saveInvoiceTemplate(user,payload); break; }
            case 'deleteInvoiceTemplate': { await deleteInvoiceTemplate(user,z.object({id:z.string()}).parse(payload).id); break; }
            case 'defaultInvoiceTemplate': { await selectDefaultInvoiceTemplate(user,z.object({id:z.string()}).parse(payload).id); break; }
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
                authorize(n && n.practitioner_id === user.id && !n.published && await canAccessPatient(user, n.patient_id));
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
                await updateInvoice(user, d.id, d.action, d.reference, d.date);
                break;
            }
            case "releaseDocument":
            case "withdrawDocument": {
                const d = z.object({ id: text }).parse(payload);
                await setDocumentRelease(user, d.id, action === "releaseDocument");
                break;
            }
            case "withdrawPhysioRecord": {
                const d = z.object({ id: text }).parse(payload);
                await withdrawPhysioRecord(user, d.id);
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
                    avatar: z.union([inlineImage, z.literal("__REMOVE__")]).optional().default(""),
                    practitioner_logo: inlineImage.optional().default(""),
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
                    .object({ current: z.string().max(128), next: password, confirm: z.string().max(128) })
                    .refine((v) => v.next === v.confirm, { message: "New password and confirmation do not match.", path: ["confirm"] })
                    .parse(payload);
                const key = "password:" + user.id;
                await peekRateLimit(key);
                const u = await one<{
                    password: string;
                }>("SELECT password FROM users WHERE id=?", user.id);
                const phoneInitial = !!(u?.password.startsWith('!phonehash:') && verifyPassword(normalizePhone(d.current),u.password.slice('!phonehash:'.length)));
                if (!u || (!verifyPassword(d.current,u.password) && !phoneInitial)) {
                    await takeRateLimit(key);
                    throw new FieldError('current','Current password is incorrect.');
                }
                if (clinicalMode && d.next.length < 12) throw new FieldError('next','Use at least 12 characters.');
                const passwordHash = hashPassword(d.next);
                await transaction(async () => {
                    const changed = await run("UPDATE users SET password=? WHERE id=? AND active=1 AND password=?", passwordHash, user.id, u.password);
                    authorize(changed.changes, "Sign in again before changing your password.");
                    await run("DELETE FROM sessions WHERE user_id=?", user.id);
                    await audit(user.id, "password.changed", user.id);
                });
                await clearRateLimit(key);
                await createSession(user.id, passwordHash);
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
                    avatar: inlineImage.optional().default(""),
                    practitioner_logo: inlineImage.optional().default(""),
                })
                    .superRefine((value, ctx) => {
                        if (value.role === 'patient' || value.phone) {
                            const phone = phoneInput.safeParse(value.phone);
                            if (!phone.success) ctx.addIssue({code:'custom', path:['phone'], message:phone.error.issues[0].message});
                        }
                        if (!clinicalMode && (value.role !== 'patient' || value.portalAccess === 'on')) {
                            if (value.role === 'patient') {
                                if (normalizePhone(value.password) !== normalizePhone(value.phone)) ctx.addIssue({code:'custom',path:['password'],message:'Initial password must match the registered phone number.'});
                            } else {
                                const initial = password.safeParse(value.password);
                                if (!initial.success) ctx.addIssue({code:'custom', path:['password'], message:initial.error.issues[0].message});
                            }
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
                    practitioner_logo: inlineImage.optional().default(""),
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
            case "issueClinicAccess": {
                const d = z.object({ id: text, verified: z.literal(true) }).parse(payload);
                const accessCode = await issueAccessCode(user, d.id);
                return { ok: true, message: "Clinic access code created.", accessCode };
            }
            case "enablePatientAccess": {
                authorize(false, "Issue a clinic access code after verifying the patient.");
            }
            case "resetPassword": {
                authorize(!clinicalMode, "Use a clinic access code.");
                authorize(user.role === "admin");
                const d = z.object({ id: text, password }).parse(payload);
                authorize(d.id !== user.id, "Change your own password in Settings.");
                authorize(!await one("SELECT id FROM users WHERE id=? AND role='patient'",d.id), "Issue a clinic access code for patient access.");
                await transaction(async () => {
                    const result = await run("UPDATE users SET password=? WHERE id=? AND password<>?", hashPassword(d.password), d.id, "!portal-disabled");
                    authorize(result.changes, "Account unavailable for password reset. Enable portal access first if it is disabled.");
                    await run("DELETE FROM sessions WHERE user_id=?", d.id);
                    await audit(user.id, "password.reset_by_admin", d.id);
                    await notify(d.id, "Your password was reset", "A clinic administrator reset your password. Contact the clinic if you did not request this.");
                });
                break;
            }
            case "shareRecord":
                return { ok: false, message: "External delivery is unavailable. Use the patient portal." };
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
                const d = z.object({ id: text }).parse(payload);
                await deactivatePatient(user, d.id);
                break;
            }
            case "toggleUser": {
                authorize(user.role === "admin");
                const d = z.object({ id: text }).parse(payload);
                authorize(d.id !== user.id, "You cannot deactivate your own account.");
                const target = await one<User>("SELECT * FROM users WHERE id=?", d.id);
                authorize(target, "User not found.");
                await transaction(async () => {
                    if (clinicalMode && target.active && target.role !== "admin") {
                        const column = target.role === "patient" ? "patient_id" : "practitioner_id";
                        authorize(!await one(`SELECT id FROM appointments WHERE ${column}=? AND status='confirmed' AND starts_at>? LIMIT 1`, d.id, new Date().toISOString()),
                            "Resolve future appointments before deactivating this account.");
                    }
                    await run("UPDATE users SET active=1-active,password=CASE WHEN password LIKE '!setup:%' THEN '!portal-disabled' ELSE password END WHERE id=?", d.id);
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
                const preserved = await saveUnavailability(user, action === "blockTime" ? {
                    practitionerId: (payload as {practitionerId?:string})?.practitionerId,
                    slots: [payload],
                } : payload);
                if (preserved) return {ok:true,message:`Unavailable time saved. Warning: ${preserved} existing appointment(s) remain booked on this date and were preserved.`};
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
                    workingStart: z.string().regex(/^\d\d:\d\d$/),
                    workingEnd: z.string().regex(/^\d\d:\d\d$/),
                    workingDays: z.string().regex(/^[0-6](,[0-6])*$/),
                    bookingHorizon: z.coerce.number().int().min(1).max(365),
                })
                    .refine(v=>v.workingStart<v.workingEnd,{message:'End time must follow start time.',path:['workingEnd']})
                    .parse(payload);
                await transaction(async () => {
                    for (const [key, value] of Object.entries(d))
                        await run(`INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT ${settingsConflictTarget} DO UPDATE SET value=excluded.value`, key, String(value));
                    await audit(user.id, "settings.updated", "clinic");
                });
                break;
            }
            case "practitionerSchedule": {
                authorize(user.role === "practitioner");
                const d = z.object({workingStart:z.string().regex(/^\d\d:\d\d$/),workingEnd:z.string().regex(/^\d\d:\d\d$/),workingDays:z.enum(["0,1,2,3,4,5,6","1,2,3,4,5,6","1,2,3,4,5"]),bookingHorizon:z.coerce.number().int().min(1).max(365)})
                    .refine(v=>v.workingStart<v.workingEnd,{message:"End time must follow start time.",path:["workingEnd"]}).parse(payload);
                await transaction(async () => {
                    for (const [key,value] of Object.entries(d)) await run(`INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT ${settingsConflictTarget} DO UPDATE SET value=excluded.value`, `practitioner.${user.id}.${key}`, String(value));
                    await audit(user.id,"settings.practitioner_schedule_updated",user.id);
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
            releaseDocument: "Document released to the patient.",
            withdrawDocument: "Document withdrawn from the patient portal.",
            withdrawPhysioRecord: "Rehabilitation record withdrawn from the patient portal.",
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
            careTemplate: "Care record template saved.",
            deleteCareTemplate: "Care record template deleted.",
            invoiceTemplate: "Invoice template saved.",
            deleteInvoiceTemplate: "Invoice template deleted.",
            defaultInvoiceTemplate: "Default invoice template updated.",
            practitionerSchedule: "Working hours saved.",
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
