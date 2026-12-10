import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { User } from "../src/lib/types";

delete process.env.DATABASE_URL;
delete process.env.VERCEL;
delete process.env.MINDSPINE_TENANT_ID;
const directory = mkdtempSync(join(tmpdir(), "mindspine-clinical-access-"));
process.env.DATABASE_PATH = join(directory, "test.sqlite");
process.env.MINDSPINE_CLINICAL_MODE = "true";
const { one, run, closeDatabase } = await import("../src/lib/db");
const { issueAccessCode, redeemAccessCode } = await import("../src/lib/clinical-access");
const { verifyPassword } = await import("../src/lib/password");

after(async () => {
    await closeDatabase();
    rmSync(directory, { recursive: true, force: true });
});

test("clinic codes are administrator-issued, scoped, expiring and atomically single use", async () => {
    for (const [id, role] of [["admin", "admin"], ["doctor", "practitioner"], ["patient", "patient"]])
        await run("INSERT INTO users(id,name,email,password,role) VALUES (?,?,?,?,?)", id, id, id + "@example.test", "!portal-disabled", role);
    const admin = (await one<User>("SELECT * FROM users WHERE id='admin'"))!;
    const doctor = (await one<User>("SELECT * FROM users WHERE id='doctor'"))!;
    const password = "Disposable-QA-password";
    await assert.rejects(issueAccessCode(doctor, "patient"), /Administrator/);
    await run("INSERT INTO sessions(token,user_id,expires_at) VALUES ('old-token','patient',?)", Date.now() + 60_000);
    const expired = await issueAccessCode(admin, "patient");
    const stored = (await one<{password: string}>("SELECT password FROM users WHERE id='patient'"))!.password;
    assert(!stored.includes(expired));
    assert(!await one("SELECT token FROM sessions WHERE token='old-token'"));
    await run("UPDATE users SET password=? WHERE id='patient'", stored.replace(/^!setup:\d+:/, "!setup:1:"));
    assert.equal(await redeemAccessCode({ email: "patient@example.test", code: expired, password }), undefined);

    const valid = await issueAccessCode(admin, "patient");
    assert.equal(await redeemAccessCode({ email: "doctor@example.test", code: valid, password }), undefined);
    const claims = await Promise.all([1, 2].map(() => redeemAccessCode({ email: "patient@example.test", code: valid, password })));
    assert.equal(claims.filter(result => result?.userId === "patient").length, 1);
    assert(verifyPassword(password, (await one<{password: string}>("SELECT password FROM users WHERE id='patient'"))!.password));
});

test("session issuance cannot outlive recovery of the credential that authorized it", async () => {
    const { persistSession } = await import("../src/lib/sessions");
    const { issueAdministratorRecovery } = await import("../src/lib/clinical-access");
    const { hashPassword } = await import("../src/lib/password");
    const oldHash = hashPassword("Old-disposable-password");
    await run("UPDATE users SET password=? WHERE id='admin'", oldHash);
    await assert.rejects(issueAdministratorRecovery("patient@example.test"), /administrator/);
    const [, code] = await Promise.all([
        persistSession("admin", oldHash),
        issueAdministratorRecovery("admin@example.test"),
    ]);
    assert.equal(await one("SELECT token FROM sessions WHERE user_id='admin'"), undefined);
    const replacement = await redeemAccessCode({ email: "admin@example.test", code, password: "New-disposable-password" });
    assert(replacement);
    await assert.rejects(persistSession("admin", oldHash), /credentials changed/);
    assert(await persistSession(replacement.userId, replacement.passwordHash));
    assert(await one("SELECT id FROM audit WHERE action='account.admin_recovery_code_issued' AND entity='admin'"));
});

test("clinical database rejects access with missing clinical mode", async () => {
    const { spawnSync } = await import("node:child_process");
    const env = { ...process.env };
    delete env.MINDSPINE_CLINICAL_MODE;
    const outside = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
        "const db=await import('./src/lib/db.ts'); await db.one('SELECT id FROM users')"], { env, encoding: "utf8" });
    assert.equal(outside.status, 1);
    assert.match(outside.stderr, /Clinical database requires clinical mode/);
});

test("document and rehabilitation withdrawal keep records and stop patient access", async () => {
    const { getAppData } = await import("../src/lib/data");
    const { setDocumentRelease } = await import("../src/lib/domain");
    const { withdrawPhysioRecord, deletePhysioRecord } = await import("../src/lib/physio-domain");
    await run("UPDATE users SET specialty='physiotherapist' WHERE id='doctor'");
    await run("INSERT INTO care_links(patient_id,clinician_id) VALUES ('patient','doctor')");
    await run("INSERT INTO files(id,patient_id,uploaded_by,name,mime,size,content) VALUES ('doc','patient','doctor','file.pdf','application/pdf',1,?)", Buffer.from("x"));
    await run("INSERT INTO notes(id,patient_id,practitioner_id,diagnosis,notes,plan,published) VALUES ('evaluation','patient','doctor','diagnosis','note','plan',1)");
    await run("INSERT INTO physio_records(id,patient_id,practitioner_id,assessment_id,kind,payload,published) VALUES ('rehab','patient','doctor','evaluation','plan','{}',1)");
    const doctor = (await one<User>("SELECT * FROM users WHERE id='doctor'"))!;
    const patient = (await one<User>("SELECT * FROM users WHERE id='patient'"))!;
    assert.equal((await getAppData(patient)).files.length, 0);
    await setDocumentRelease(doctor, "doc", true);
    assert.equal((await getAppData(patient)).files.length, 1);
    await assert.rejects(setDocumentRelease(patient, "doc", false), /permission/);
    await setDocumentRelease(doctor, "doc", false);
    await assert.rejects(withdrawPhysioRecord(patient, "rehab"), /permission/);
    await withdrawPhysioRecord(doctor, "rehab");
    await assert.rejects(deletePhysioRecord(doctor, "rehab"), /retained/);
    await run("UPDATE notes SET published=0 WHERE id='evaluation'");
    await run("UPDATE notes SET published=1 WHERE id='evaluation'");
    const data = await getAppData(patient);
    assert.equal(data.files.length, 0);
    assert.equal(data.physioRecords.length, 0);
    assert(await one("SELECT id FROM files WHERE id='doc'"));
    assert(await one("SELECT id FROM physio_records WHERE id='rehab' AND withdrawn=1"));
    assert(await one("SELECT id FROM audit WHERE action='file.withdrawn' AND entity='doc'"));
    assert(await one("SELECT id FROM audit WHERE action='physio.record_withdrawn' AND entity='rehab'"));
});
