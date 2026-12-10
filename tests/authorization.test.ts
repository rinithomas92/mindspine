import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { User } from "../src/lib/types";

delete process.env.DATABASE_URL;
delete process.env.VERCEL;
const directory = mkdtempSync(join(tmpdir(), "mindspine-authz-"));
process.env.DATABASE_PATH = join(directory, "test.sqlite");

const { all, closeDatabase, one, run } = await import("../src/lib/db");
const { book, canAccessPatient, changeAppointment, deactivatePatient, updateInvoice } = await import("../src/lib/domain");
const { getAppData } = await import("../src/lib/data");
const { saveClinicalNote } = await import("../src/lib/clinical-notes");

after(async () => {
    await closeDatabase();
    rmSync(directory, { recursive: true, force: true });
});

async function createUser(id: string, role: User["role"], specialty = "") {
    await run("INSERT INTO users(id,name,email,password,role,specialty) VALUES (?,?,?,?,?,?)", id, id, id + "@example.test", "unused", role, specialty);
    return (await one<User>("SELECT * FROM users WHERE id=?", id))!;
}

const admin = await createUser("admin", "admin");
const doctor = await createUser("doctor", "practitioner", "physiotherapist");
const otherDoctor = await createUser("other-doctor", "practitioner", "physiotherapist");
const psychologist = await createUser("psychologist", "practitioner", "psychologist");
const patient = await createUser("patient", "patient");
const otherPatient = await createUser("other-patient", "patient");
const future = (days: number) => new Date(Date.now() + days * 86400000).toISOString();
const draft = { diagnosis: "Summary", notes: "Private note", plan: "Plan", published: false };

test("a clinician cannot gain record access by booking or by owning an appointment without a care link", async () => {
    await run("INSERT INTO slots(id,practitioner_id,starts_at) VALUES ('doctor-slot',?,?)", doctor.id, future(4));
    await run("INSERT INTO appointments(id,patient_id,practitioner_id,starts_at,service,amount,status) VALUES ('legacy',?,?,?,'Review',0,'cancelled')", patient.id, doctor.id, future(3));
    await run("INSERT INTO appointments(id,patient_id,practitioner_id,starts_at,service,amount) VALUES ('active-legacy',?,?,?,'Review',0)", patient.id, doctor.id, future(2));
    await run("INSERT INTO care_links(patient_id,clinician_id) VALUES (?,?)", patient.id, otherDoctor.id);
    const { noteId } = await saveClinicalNote(otherDoctor, { ...draft, patientId: patient.id });

    await assert.rejects(book(doctor, "doctor-slot", patient.id, "Progress review", ""), /patient in your care/);
    assert.equal(await canAccessPatient(doctor, patient.id), false);
    assert.equal(await canAccessPatient(otherDoctor, patient.id), true);
    const workspace = await getAppData(doctor);
    assert(workspace.appointments.some(visit => visit.id === "legacy"));
    assert(!workspace.patients.some(record => record.id === patient.id));
    assert(!workspace.notes.some(note => note.id === noteId));
    await assert.rejects(saveClinicalNote(doctor, { ...draft, patientId: patient.id }), /patient in your care/);
    assert.equal((await all("SELECT id FROM appointments WHERE practitioner_id=?", doctor.id)).length, 2);

    const appointment = await book(patient, "doctor-slot", otherPatient.id, "Progress review", "");
    assert.equal(await canAccessPatient(doctor, patient.id), true);
    assert.equal(await canAccessPatient(doctor, otherPatient.id), false);
    await changeAppointment(patient, appointment, "cancel");
    await run("INSERT INTO slots(id,practitioner_id,starts_at) VALUES ('follow-up-slot',?,?)", doctor.id, future(6));
    assert(await book(doctor, "follow-up-slot", patient.id, "Progress review", ""));
    await run("DELETE FROM care_links WHERE patient_id=? AND clinician_id=?", patient.id, doctor.id);
    assert.equal(await canAccessPatient(doctor, patient.id), false);
});

test("invoice writes follow appointment ownership, specialty and patient identity", async () => {
    await run("INSERT INTO slots(id,practitioner_id,starts_at) VALUES ('invoice-slot',?,?)", otherDoctor.id, future(5));
    const appointment = await book(admin, "invoice-slot", otherPatient.id, "Progress review", "");
    assert.equal(await canAccessPatient(otherDoctor, otherPatient.id), true);
    const invoice = (await one<{ id: string }>("SELECT id FROM invoices WHERE appointment_id=?", appointment))!;
    for (const actor of [doctor, psychologist, patient]) {
        await assert.rejects(updateInvoice(actor, invoice.id, "paid", "receipt"));
        assert(!(await getAppData(actor)).invoices.some(record => record.id === invoice.id));
    }
    await assert.rejects(updateInvoice(otherPatient, invoice.id, "paid", "receipt"));

    await run("INSERT INTO slots(id,practitioner_id,starts_at) VALUES ('psychology-slot',?,?)", psychologist.id, future(7));
    const psychologyVisit = await book(patient, "psychology-slot", patient.id, "Initial consultation", "");
    const psychologyInvoice = (await one<{ id: string }>("SELECT id FROM invoices WHERE appointment_id=?", psychologyVisit))!;
    await assert.rejects(updateInvoice(psychologist, psychologyInvoice.id, "paid", "receipt"));
    assert.equal((await one<{ status: string }>("SELECT status FROM invoices WHERE id=?", invoice.id))?.status, "unpaid");
    assert.equal((await all("SELECT id FROM audit WHERE entity=?", invoice.id)).length, 0);

    assert((await getAppData(otherDoctor)).invoices.some(record => record.id === invoice.id));
    await updateInvoice(otherDoctor, invoice.id, "paid", "receipt");
    await assert.rejects(updateInvoice(otherDoctor, invoice.id, "refunded", "refund"));
    await assert.rejects(updateInvoice(admin, invoice.id, "refunded", "refund"), /Cancel or complete/);
    await changeAppointment(admin, appointment, "cancel");
    await updateInvoice(admin, invoice.id, "refunded", "refund");
});

test("patient deactivation is admin-only even for a treating clinician", async () => {
    await run("INSERT INTO slots(id,practitioner_id,starts_at) VALUES ('deactivation-slot',?,?)", otherDoctor.id, future(8));
    await book(admin, "deactivation-slot", otherPatient.id, "Progress review", "");
    await run("INSERT INTO sessions VALUES ('patient-session',?,?)", otherPatient.id, Date.now() + 60_000);
    await assert.rejects(deactivatePatient(doctor, otherPatient.id), /permission/);
    await assert.rejects(deactivatePatient(otherDoctor, otherPatient.id), /permission/);
    await assert.rejects(deactivatePatient(patient, otherPatient.id), /permission/);
    assert.equal((await one<User>("SELECT active FROM users WHERE id=?", otherPatient.id))?.active, 1);
    assert(await one("SELECT token FROM sessions WHERE user_id=?", otherPatient.id));

    await deactivatePatient(admin, otherPatient.id);
    assert.equal((await one<User>("SELECT active FROM users WHERE id=?", otherPatient.id))?.active, 0);
    assert(!(await one("SELECT token FROM sessions WHERE user_id=?", otherPatient.id)));
    assert(!(await one("SELECT id FROM appointments WHERE patient_id=? AND status='confirmed'", otherPatient.id)));
});
