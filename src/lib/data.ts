import { clinicalMode, clinicalDirectoryFilter } from "./clinical-access";
import { bookingSlots } from "./scheduling";
import {scheduleDefaults, practitionerSchedule, scheduleTime} from './schedule-defaults';
import type {PhysioRecord} from "./physio";
import { patientNote } from './note-visibility';
import { all, audit } from "./db";
import { settings, patientsInCare, invoiceScope } from "./domain";
import {ensureServices, type Service} from './services';
import {listCareRecordTemplates} from './care-record-templates';
import {listInvoiceTemplates,defaultInvoiceTemplateId} from './invoice-templates';
import type { AppData, User, Appointment, ClinicalNote, Invoice, Notification, Slot, FileRecord, Audit, } from "./types";
const publicUser = "CASE WHEN password LIKE '!%' THEN 0 ELSE 1 END portal_access,id,name,email,role,specialty,active,phone,date_of_birth,gender,referral_source,avatar,practitioner_logo,created_at";
export async function getAppData(user: User): Promise<AppData> {
    const apFilter = user.role === "admin"
        ? "1=1"
        : user.role === "patient"
            ? "a.patient_id=?"
            : "a.practitioner_id=?";
    const args = user.role === "admin" ? [] : [user.id];
    const invoiceAccess = invoiceScope(user);
    const todayStart = Date.parse(scheduleTime(new Date().toLocaleDateString("en-CA", {timeZone:"Asia/Kolkata"}), "00:00"));
    const recentPeriodStart = new Date(todayStart - 1440 * 60000).toISOString();
    const inCurrentSchedule = (period: { starts_at: string; duration_minutes: number }) => Date.parse(period.starts_at) + period.duration_minutes * 60000 > todayStart;
    // Independent reads share the existing bounded connection pool; no patient data is cached.
    const [appointments, rawPatients, clinicianLinks, notes, invoices, prefs, physioRecords, users, practitioners, notifications, slots, files, audits] = await Promise.all([
        all<Appointment>(`SELECT a.*,p.name patient,c.name practitioner FROM appointments a JOIN users p ON p.id=a.patient_id JOIN users c ON c.id=a.practitioner_id WHERE ${apFilter} ORDER BY a.starts_at`, ...args),
        user.role === "patient"
        ? [user]
        : user.role === "admin"
            ? all<User>(`SELECT ${publicUser},'' history FROM users WHERE role='patient' AND active=1 ORDER BY name`) : all<User>(`SELECT ${publicUser},history FROM users WHERE role='patient' AND active=1 AND id IN (${patientsInCare}) ORDER BY name`, user.id),
        // Include co-clinicians, but only for active patients visible in this workspace.
        user.role === "patient" ? [] : all<{ patient_id: string; clinician_id: string }>(
            `WITH visible_patients AS (
                SELECT id FROM users WHERE role='patient' AND active=1
                ${user.role === 'practitioner' ? `AND id IN (${patientsInCare})` : ''}
            )
            SELECT patient_id, clinician_id FROM care_links WHERE patient_id IN (SELECT id FROM visible_patients)`,
            ...(user.role === 'practitioner' ? [user.id] : [])),
        user.role === "admin"
        ? []
        : all<ClinicalNote>(`SELECT n.*,p.name patient,c.name practitioner FROM notes n JOIN users p ON p.id=n.patient_id JOIN users c ON c.id=n.practitioner_id WHERE ${user.role === "patient" ? "n.patient_id=? AND n.published=1" : `n.patient_id IN (${patientsInCare})`} ORDER BY n.created_at DESC`, user.id),
        all<Invoice>(`SELECT i.*,p.name patient,a.service FROM invoices i JOIN users p ON p.id=i.patient_id JOIN appointments a ON a.id=i.appointment_id WHERE ${invoiceAccess.filter} ORDER BY i.created_at DESC`, ...invoiceAccess.args),
        settings(),
        user.role === "admin" || (user.role === "practitioner" && user.specialty !== "physiotherapist") ? [] : all<PhysioRecord>(`SELECT r.*,p.name patient,c.name practitioner FROM physio_records r JOIN users p ON p.id=r.patient_id JOIN users c ON c.id=r.practitioner_id WHERE ${user.role==='patient' ? `r.patient_id=? AND r.published=1 ${clinicalMode ? "AND r.withdrawn=0" : ""} AND EXISTS (SELECT 1 FROM notes n WHERE n.id=r.assessment_id AND n.patient_id=r.patient_id AND n.published=1)` : `r.patient_id IN (${patientsInCare})`} ORDER BY r.created_at DESC,r.id DESC`,user.id),
        user.role === "admin"
            ? all<User>(`SELECT ${publicUser},'' history FROM users ORDER BY role,name`) : [],
        all<User>(`SELECT ${clinicalMode && user.role === "patient" ? "id,name,role,specialty,active,avatar,'' email,'' phone,'' date_of_birth,'' gender,'' referral_source,'' practitioner_logo,'' created_at" : publicUser},'' history FROM users WHERE role='practitioner' AND active=1${user.role === "patient" ? clinicalDirectoryFilter : ""} ORDER BY name`),
        all<Notification>("SELECT * FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 100", user.id),
        bookingSlots(user),
        user.role === "admin"
            ? []
            : all<FileRecord>(`SELECT f.id,f.patient_id,f.name,f.mime,f.size,f.created_at,f.appointment_id,f.document_type,f.description,f.uploaded_by uploader_id,${clinicalMode ? "f.published" : "1 published"},u.name uploaded_by FROM files f JOIN users u ON u.id=f.uploaded_by WHERE ${user.role === "patient" ? "f.patient_id=?" + (clinicalMode ? " AND f.published=1" : "") : `f.patient_id IN (${patientsInCare})`} ORDER BY f.created_at DESC`, user.id),
        user.role === "admin"
            ? all<Audit>("SELECT a.id,u.name actor,a.action,a.entity,a.created_at FROM audit a JOIN users u ON u.id=a.actor_id ORDER BY a.rowid DESC LIMIT 60") : [],
    ]);
    const clinicianMap = new Map<string, Set<string>>();
    for (const row of clinicianLinks) {
        if (!clinicianMap.has(row.patient_id)) clinicianMap.set(row.patient_id, new Set());
        clinicianMap.get(row.patient_id)!.add(row.clinician_id);
    }
    const patients = rawPatients.map((p) => ({ ...p, clinicianIds: [...(clinicianMap.get(p.id) ?? [])] }));
    for (const practitioner of practitioners) await ensureServices(practitioner.id);
    const services = await all<Service>('SELECT * FROM services ORDER BY name');
    const careRecordTemplates = await listCareRecordTemplates(user);
    const invoiceTemplates = await listInvoiceTemplates(user);
    const selectedInvoiceTemplate = await defaultInvoiceTemplateId(user);
    return {
        services,
        careRecordTemplates,
        invoiceTemplates,
        defaultInvoiceTemplateId:selectedInvoiceTemplate,
        physioRecords,
        generatedAt: new Date().toISOString(),
        user: {
            id: user.id,
            name: user.name,
            email: user.email,
            role: user.role,
            specialty: user.specialty,
            active: user.active,
            phone: user.phone,
            date_of_birth: user.date_of_birth,
            gender: user.gender,
            referral_source: user.referral_source,
            history: user.history,
            avatar: user.avatar,
            practitioner_logo: user.practitioner_logo,
            created_at: user.created_at,
        },
        appointments,
        patients: patients.map((p) => ({
            portal_access: p.portal_access,
            id: p.id,
            name: p.name,
            email: p.email,
            role: p.role,
            specialty: p.specialty,
            active: p.active,
            phone: p.phone,
            date_of_birth: p.date_of_birth,
            gender: p.gender,
            referral_source: p.referral_source,
            history: p.history,
            avatar: p.avatar,
            practitioner_logo: p.practitioner_logo,
            created_at: p.created_at,
            clinicianIds: p.clinicianIds,
        })),
        notes: user.role === 'patient' ? notes.map(patientNote) : notes,
        invoices,
        users,
        practitioners,
        notifications,
        slots,
        occupiedPeriods: await all<{practitioner_id:string;starts_at:string;duration_minutes:number}>("SELECT practitioner_id,starts_at,duration_minutes FROM appointments WHERE status!='cancelled' AND starts_at>?", recentPeriodStart).then(periods => periods.filter(inCurrentSchedule)),
        explicitSlots: user.role === 'patient' ? [] : await all<Slot>(`SELECT s.*,u.name practitioner,0 booked FROM slots s JOIN users u ON u.id=s.practitioner_id WHERE s.starts_at>? ${user.role === 'practitioner' ? 'AND s.practitioner_id=?' : ''} ORDER BY s.starts_at`, new Date().toISOString(), ...(user.role === 'practitioner' ? [user.id] : [])).then(rows => rows.map(s => ({...s, booked: Number(appointments.some(a => a.status !== 'cancelled' && a.practitioner_id === s.practitioner_id && Date.parse(a.starts_at) < Date.parse(s.starts_at) + s.duration_minutes*60000 && Date.parse(s.starts_at) < Date.parse(a.starts_at) + a.duration_minutes*60000))}))),
        unavailableSlots: await all<Slot>(`SELECT s.*,u.name practitioner,0 booked FROM unavailable_slots s JOIN users u ON u.id=s.practitioner_id WHERE s.starts_at>? ${user.role === "practitioner" ? "AND s.practitioner_id=?" : ""} ORDER BY s.starts_at`, recentPeriodStart, ...(user.role === "practitioner" ? [user.id] : [])).then(periods => periods.filter(inCurrentSchedule)),
        files,
        audits,
        settings: {
            clinicName: prefs.clinicName,
            address: prefs.address,
            cancellationHours: Number(prefs.cancellationHours),
            workingStart: prefs.workingStart ?? scheduleDefaults.workingStart,
            workingEnd: prefs.workingEnd ?? scheduleDefaults.workingEnd,
            workingDays: prefs.workingDays ?? scheduleDefaults.workingDays,
            bookingHorizon: Number(prefs.bookingHorizon ?? scheduleDefaults.bookingHorizon),
        },
        practitionerSchedules: Object.fromEntries(practitioners.map(p => [p.id, practitionerSchedule(prefs,p.id)])),
        demo: user.id === "demo-physiotherapist",
    };
}
export async function recordAccess(user: User, entity: string) {
    await audit(user.id, "record.viewed", entity);
}
