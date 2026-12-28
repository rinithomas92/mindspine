import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Pool, type PoolClient } from "pg";
import { sqliteSchema, postgresSchema, careLinksSchema, physioSchema, unavailableSchema } from "../src/lib/schema";
import { migratePostgresTenancy, migrateSqliteTenancy } from "../src/lib/tenant-migration";
import { activeTenantPrincipal, tenantTables } from "../src/lib/tenant-schema";

const recordsSchema = careLinksSchema + physioSchema + unavailableSchema;
const fixture = `
    INSERT INTO users(id,name,email,password,role) VALUES
       ('doctor','Doctor','doctor@example.test','unused','practitioner'),
       ('patient','Patient','patient@example.test','!portal-disabled','patient');
    INSERT INTO appointments(id,patient_id,practitioner_id,starts_at,service,amount)
       VALUES ('visit','patient','doctor','2028-01-01T10:00:00.000Z','Consultation',0);
    INSERT INTO notes(id,patient_id,practitioner_id,appointment_id,diagnosis,notes,plan)
       VALUES ('note','patient','doctor','visit','Summary','Private','Plan');
    INSERT INTO invoices(id,patient_id,appointment_id,amount,status,payment_reference)
       VALUES ('invoice','patient','visit',120000,'paid','receipt');
    INSERT INTO sessions(token,user_id,expires_at) VALUES ('legacy-session','doctor',9999999999999);
`;
const principals = [{ id: "doctor", role: "practitioner" }, { id: "patient", role: "patient" }];
const tenantId = "clinic-a";

test("SQLite preserves legacy rows and refuses foreign ownership or a second clinic in the file", async () => {
    const directory = mkdtempSync(join(tmpdir(), "mindspine-tenant-sqlite-"));
    const path = join(directory, "legacy.sqlite");
    const db = new DatabaseSync(path);
    try {
        db.exec(sqliteSchema + recordsSchema);
        db.exec(fixture.replace("9999999999999", "99999999999"));
        const rowCounts = Object.fromEntries(tenantTables.map(table => [table, db.prepare(`SELECT count(*) AS count FROM ${table}`).get()?.count]));
        const approval = { tenantId, confirmSinglePractice: true, principals, rowCounts };
        await assert.rejects(migrateSqliteTenancy(db, { ...approval, principals: [] }), /inventory/);
        assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name='tenants'").get(), undefined);
        await migrateSqliteTenancy(db, approval);
        assert.equal(db.prepare("SELECT notes FROM notes WHERE id='note'").get()?.notes, "Private");
        assert.equal(db.prepare("SELECT tenant_id FROM sessions WHERE token='legacy-session'").get()?.tenant_id, tenantId);
        assert.equal(db.prepare("SELECT amount FROM invoices WHERE id='invoice' AND status='paid'").get()?.amount, 120000);
        assert.equal(db.prepare("SELECT count(*) AS count FROM care_links").get()?.count, 0);
        assert.equal(db.prepare("SELECT active FROM portal_grants WHERE chart_id='patient'").get()?.active, 0);
        db.exec("UPDATE users SET password='enabled' WHERE id='patient'");
        assert.equal(db.prepare("SELECT active FROM portal_grants WHERE chart_id='patient'").get()?.active, 1);
        assert.throws(() => db.exec("INSERT INTO tenants VALUES ('clinic-b')"), /one tenant/);
        assert.throws(() => db.exec("UPDATE appointments SET tenant_id='clinic-b'"), /immutable|Invalid tenant relationship/);
        assert.throws(() => db.exec("INSERT INTO settings(key,value,tenant_id) VALUES ('other','value','clinic-b')"), /Invalid database tenant/);
        const check = `
            const { all, closeDatabase } = await import("./src/lib/db.ts");
            const assert = (await import("node:assert/strict")).default;
            try { assert.deepEqual(await all("SELECT id FROM tenants"), [{ id: "clinic-a" }]); }
            finally { await closeDatabase(); }
        `;
        const env = { ...process.env, DATABASE_URL: "", VERCEL: "", DATABASE_PATH: path, MINDSPINE_TENANT_ID: "clinic-a" };
        execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", check], { env });
        assert.throws(() => execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", check], {
            env: { ...env, MINDSPINE_TENANT_ID: "clinic-b" }, stdio: "pipe",
        }), /tenant does not match/);
    } finally {
        db.close();
        rmSync(directory, { recursive: true, force: true });
    }
});

let pgBin: string | undefined;
try {
    const path = execFileSync("pg_config", ["--bindir"], { encoding: "utf8" }).trim();
    if (existsSync(join(path, "initdb")) && process.getuid?.() !== 0) pgBin = path;
} catch { /* SQLite tests also run on machines without PostgreSQL server binaries. */ }

test("shared PostgreSQL isolates two clinics with restricted RLS and transaction-local context", { skip: !pgBin }, async t => {
    const directory = mkdtempSync(join(tmpdir(), "mindspine-tenant-pg-"));
    const data = join(directory, "db");
    const port = 55439;
    const command = (name: string, args: string[]) => execFileSync(join(pgBin!, name), args, { stdio: "pipe" });
    let started = false;
    let owner: Pool | undefined;
    let runtime: Pool | undefined;
    try {
        command("initdb", ["-D", data, "-U", "migration_owner", "--auth=trust", "--no-locale"]);
        command("pg_ctl", ["-D", data, "-l", join(directory, "postgres.log"),
            "-o", `-c listen_addresses='' -k ${directory} -p ${port}`, "-w", "start"]);
        started = true;
        const connection = { host: directory, port, database: "postgres", max: 1 };
        owner = new Pool({ ...connection, user: "migration_owner" });
        await owner.query(postgresSchema + recordsSchema + fixture + `
            ALTER TABLE users ADD COLUMN specialty TEXT NOT NULL DEFAULT '';
            ALTER TABLE users ADD COLUMN practitioner_logo TEXT NOT NULL DEFAULT '';
            ALTER TABLE notes ADD COLUMN assessment_json TEXT NOT NULL DEFAULT '';
        `);
        const rowCounts = Object.fromEntries(await Promise.all(tenantTables.map(async table => [
            table, Number((await owner!.query(`SELECT count(*) FROM ${table}`)).rows[0].count),
        ])));
        const migration = await owner.connect();
        try {
            const approval = { tenantId, confirmSinglePractice: true, principals, rowCounts };
            await assert.rejects(migratePostgresTenancy(migration, { ...approval, rowCounts: { ...rowCounts, notes: 0 } }), /row count/);
            assert.equal((await migration.query("SELECT to_regclass('public.tenants') AS relation")).rows[0].relation, null);
            await migratePostgresTenancy(migration, approval);
            await migration.query("CREATE ROLE tenant_test_login LOGIN IN ROLE mindspine_runtime");
            await migration.query("INSERT INTO tenants VALUES ('clinic-b')");
        } finally { migration.release(); }

        runtime = new Pool({ ...connection, user: "tenant_test_login" });
        const scope = async (tenant: string, work: (client: PoolClient) => Promise<void>) => {
            const client = await runtime!.connect();
            try {
                await client.query("BEGIN");
                await client.query("SELECT set_config('mindspine.tenant_id',$1,true)", [tenant]);
                await work(client);
                await client.query("COMMIT");
            } catch (error) {
                await client.query("ROLLBACK");
                throw error;
            } finally { client.release(); }
        };
        await scope("clinic-b", async client => {
            await client.query(`
                INSERT INTO users(id,name,email,password,role) VALUES
                  ('other-doctor','Other','doctor@example.test','unused','practitioner'),
                  ('other-patient','Other','patient@example.test','enabled','patient');
                INSERT INTO settings(key,value) VALUES ('clinicName','Clinic B');
                INSERT INTO appointments(id,patient_id,practitioner_id,starts_at,service,amount)
                    VALUES ('visit-b','other-patient','other-doctor','2028-01-01T10:00:00.000Z','Consultation',0);
            `);
            assert.deepEqual((await client.query("SELECT id FROM appointments")).rows, [{ id: "visit-b" }]);
            assert.equal((await client.query("UPDATE notes SET notes='other' WHERE id='note'")).rowCount, 0);
            assert.equal((await client.query("SELECT * FROM sessions WHERE token='legacy-session'")).rowCount, 0);
            assert.equal((await client.query("SELECT * FROM invoices WHERE id='invoice'")).rowCount, 0);
            assert.equal((await client.query(`SELECT u.id FROM users u WHERE ${activeTenantPrincipal}`)).rowCount, 2);
        });
        assert.equal((await runtime.query("SELECT * FROM users")).rowCount, 0);
        await assert.rejects(scope("clinic-b", async client => {
            await client.query("INSERT INTO care_links(patient_id,clinician_id) VALUES ('patient','other-doctor')");
        }), /foreign key/);
        await assert.rejects(scope("clinic-b", async client => {
            await client.query("UPDATE appointments SET tenant_id='clinic-a' WHERE id='visit-b'");
        }), /row-level security/);
        await assert.rejects(scope("clinic-a", async client => {
            await client.query("UPDATE portal_grants SET active=1");
        }), /permission denied/);
        await scope("clinic-a", async client => {
            assert.deepEqual((await client.query("SELECT id FROM appointments")).rows, [{ id: "visit" }]);
            assert.equal((await client.query("SELECT notes FROM notes")).rows[0].notes, "Private");
            assert.equal((await client.query("SELECT amount FROM invoices WHERE id='invoice' AND status='paid'")).rows[0].amount, 120000);
            assert.equal((await client.query("SELECT * FROM care_links")).rowCount, 0);
            assert.deepEqual((await client.query(`SELECT u.id FROM users u WHERE ${activeTenantPrincipal}`)).rows, [{ id: "doctor" }]);
            await client.query("UPDATE users SET password='enabled' WHERE id='patient'");
            assert.equal((await client.query(`SELECT u.id FROM users u WHERE ${activeTenantPrincipal}`)).rowCount, 2);
        });
        assert.equal((await runtime.query("SELECT * FROM appointments")).rowCount, 0);

        const url = new URL("postgresql://tenant_test_login@localhost/postgres");
        url.searchParams.set("host", directory);
        url.searchParams.set("port", String(port));
        const appCheck = `
            const { all, transaction, closeDatabase } = await import("./src/lib/db.ts");
            const { takeRateLimit } = await import("./src/lib/domain.ts");
            const { getAppData } = await import("./src/lib/data.ts");
            const assert = (await import("node:assert/strict")).default;
            try {
                assert.deepEqual(await all("SELECT id FROM appointments"), [{ id: "visit" }]);
                const [doctor] = await all("SELECT * FROM users WHERE id='doctor'");
                const workspace = await getAppData(doctor);
                assert.deepEqual(workspace.appointments.map(row => row.id), ["visit"]);
                assert.deepEqual(workspace.practitioners.map(row => row.id), ["doctor"]);
                assert.equal(workspace.patients.length, 0);
                assert.equal(workspace.notes.length, 0);
                await takeRateLimit("tenant-test");
                await takeRateLimit("tenant-test");
                assert.equal((await all("SELECT attempts FROM rate_limits"))[0].attempts, 2);
                await transaction(async () => assert.deepEqual(await all("SELECT id FROM tenants"), [{ id: "clinic-a" }]));
            } finally { await closeDatabase(); }
        `;
        const appEnv = { ...process.env, DATABASE_URL: url.toString(), MINDSPINE_TENANT_ID: "clinic-a" };
        execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", appCheck], { env: appEnv });
        const tenantTemplates = `
            const assert = (await import('node:assert/strict')).default;
            const db = await import('./src/lib/db.ts');
            const care = await import('./src/lib/care-record-templates.ts');
            const invoice = await import('./src/lib/invoice-templates.ts');
            const user = id => ({id,role:'practitioner',specialty:'physiotherapist'});
            const draft = {name:'Follow-up',formType:'physiotherapy',notes:'Review',diagnosis:'',plan:'',fields:{}};
            const bill = {name:'Simple',title:'Invoice',subtitle:'',footerNote:'',showPaymentDetails:true};
            try {
                const doctor = user('doctor');
                const careId = await care.saveCareRecordTemplate(doctor,draft);
                const billId = await invoice.saveInvoiceTemplate(doctor,bill);
                await care.saveCareRecordTemplate(doctor,{...draft,id:careId,notes:'Updated'});
                await invoice.saveInvoiceTemplate(doctor,{...bill,id:billId,title:'Updated invoice'});
                await invoice.selectDefaultInvoiceTemplate(doctor,billId);
                assert.equal(await invoice.defaultInvoiceTemplateId(doctor),billId);
                assert.equal((await care.listCareRecordTemplates(doctor))[0].notes,'Updated');
                assert.equal((await invoice.listInvoiceTemplates(doctor))[0].title,'Updated invoice');
                await assert.rejects(care.deleteCareRecordTemplate(user('other-doctor'),careId),/unavailable/);
                await assert.rejects(invoice.selectDefaultInvoiceTemplate(user('other-doctor'),billId),/unavailable/);
                await care.deleteCareRecordTemplate(doctor,careId);
                await invoice.deleteInvoiceTemplate(doctor,billId);
                assert.equal(await invoice.defaultInvoiceTemplateId(doctor),'');
                assert.equal((await care.listCareRecordTemplates(doctor)).length,0);
            } finally { await db.closeDatabase(); }
        `;
        execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", tenantTemplates], { env: appEnv });
        assert.throws(() => execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", tenantTemplates], {
            env: { ...appEnv, MINDSPINE_TENANT_ID: "clinic-b" }, stdio: "pipe",
        }), /Template unavailable|unavailable/);
        url.username = "migration_owner";
        assert.throws(() => execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", appCheck], {
            env: { ...appEnv, DATABASE_URL: url.toString() }, stdio: "pipe",
        }), /runtime role is not restricted/);
        await t.test("single-practice PostgreSQL fails closed and serializes session issuance with recovery", async () => {
            await owner!.query("CREATE DATABASE clinical_fixture");
            const clinicalUrl = new URL(url);
            clinicalUrl.pathname = "/clinical_fixture";
            const env = { ...process.env, DATABASE_URL: clinicalUrl.toString(), MINDSPINE_CLINICAL_MODE: "true" };
            delete (env as NodeJS.ProcessEnv).MINDSPINE_TENANT_ID;
            const execute = (source: string, settings = env) => execFileSync(process.execPath,
                ["--import", "tsx", "--input-type=module", "-e", source], { env: settings, stdio: "pipe", timeout: 15000 });
            const probe = `
                const db = await import("./src/lib/db.ts");
                try { await db.one("SELECT 1"); } finally { await db.closeDatabase(); }
            `;
            assert.throws(() => execute(probe), /clinical schema does not match/);
            execute(`
                const { initializeDatabase, closeDatabase, transaction, run, one } = await import("./src/lib/db.ts");
                const { persistSession } = await import("./src/lib/sessions.ts");
                const { issueAdministratorRecovery, redeemAccessCode } = await import("./src/lib/clinical-access.ts");
                const { hashPassword } = await import("./src/lib/password.ts");
                const assert = (await import("node:assert/strict")).default;
                try {
                    await initializeDatabase();
                    const oldHash = hashPassword("Old-disposable-password");
                    await run("INSERT INTO users(id,name,email,password,role) VALUES ('admin','Admin','admin@example.test',?,'admin')", oldHash);

                    // Recovery establishes a snapshot while the old session remains uncommitted.
                    let sessionInserted, recoverySnapshot;
                    const inserted = new Promise(resolve => { sessionInserted = resolve; });
                    const snapshot = new Promise(resolve => { recoverySnapshot = resolve; });
                    const signIn = transaction(async () => {
                        await persistSession("admin", oldHash);
                        sessionInserted();
                        await snapshot;
                    });
                    await inserted;
                    const recovery = transaction(async () => {
                        await one("SELECT id FROM users WHERE id='admin'");
                        recoverySnapshot();
                        return issueAdministratorRecovery("admin@example.test");
                    });
                    const [, code] = await Promise.all([signIn, recovery]);
                    assert.equal(await one("SELECT token FROM sessions"), undefined);
                    const credential = await redeemAccessCode({email:"admin@example.test",code,password:"New-disposable-password"});
                    assert(credential);
                    await assert.rejects(persistSession("admin", oldHash), /credentials changed/);
                    await persistSession(credential.userId, credential.passwordHash);

                    // A password change and stale sign-in may run in either order. Neither can retain an old session.
                    const newerHash = hashPassword("Another-disposable-password");
                    const rotate = transaction(async () => {
                        await run("UPDATE users SET password=? WHERE id='admin'", newerHash);
                        await run("DELETE FROM sessions WHERE user_id='admin'");
                    });
                    await Promise.allSettled([rotate, persistSession("admin", credential.passwordHash)]);
                    await rotate;
                    assert.equal(await one("SELECT token FROM sessions"), undefined);
                    await assert.rejects(persistSession("admin", credential.passwordHash), /credentials changed/);
                    assert(await persistSession("admin", newerHash));
                } finally { await closeDatabase(); }
            `);
            const clinicalOwner = new Pool({ ...connection, database: "clinical_fixture", user: "migration_owner" });
            try {
                await clinicalOwner.query("CREATE ROLE mindspine_staging_app LOGIN");
                const deployment = readFileSync("docs/DEPLOYMENT.md", "utf8");
                const grants = deployment.slice(deployment.indexOf("```sql", deployment.indexOf("After migration, apply these grants")) + 6).split("```")[0];
                await clinicalOwner.query(grants);
                await clinicalOwner.query(`INSERT INTO users(id,name,email,password,role,specialty) VALUES
                    ('doctor','Doctor','doctor@example.test','hash','practitioner','physiotherapist'),
                    ('other','Other','other@example.test','hash','practitioner','physiotherapist')`);
                const restricted = new URL(clinicalUrl);
                restricted.username = "mindspine_staging_app";
                execute(`
                    const assert = (await import('node:assert/strict')).default;
                    const db = await import('./src/lib/db.ts');
                    const care = await import('./src/lib/care-record-templates.ts');
                    const invoice = await import('./src/lib/invoice-templates.ts');
                    const user = id => ({id,role:'practitioner',specialty:'physiotherapist'});
                    const draft = {name:'Follow-up',formType:'physiotherapy',notes:'Review',diagnosis:'',plan:'',fields:{}};
                    const bill = {name:'Simple',title:'Invoice',subtitle:'',footerNote:'',showPaymentDetails:true};
                    try {
                        const doctor=user('doctor'), other=user('other');
                        const careId=await care.saveCareRecordTemplate(doctor,draft);
                        const billId=await invoice.saveInvoiceTemplate(doctor,bill);
                        await care.saveCareRecordTemplate(doctor,{...draft,id:careId,notes:'Updated'});
                        await invoice.saveInvoiceTemplate(doctor,{...bill,id:billId,title:'Updated invoice'});
                        await invoice.selectDefaultInvoiceTemplate(doctor,billId);
                        assert.equal(await invoice.defaultInvoiceTemplateId(doctor),billId);
                        await assert.rejects(care.saveCareRecordTemplate(other,{...draft,id:careId}),/unavailable/);
                        await assert.rejects(invoice.saveInvoiceTemplate(other,{...bill,id:billId}),/unavailable/);
                        await assert.rejects(care.deleteCareRecordTemplate(other,careId),/unavailable/);
                        await assert.rejects(invoice.deleteInvoiceTemplate(other,billId),/unavailable/);
                        await assert.rejects(invoice.selectDefaultInvoiceTemplate(other,billId),/unavailable/);
                        assert.equal((await care.listCareRecordTemplates(doctor))[0].notes,'Updated');
                        assert.equal((await invoice.listInvoiceTemplates(doctor))[0].title,'Updated invoice');
                        await care.deleteCareRecordTemplate(doctor,careId);
                        await invoice.deleteInvoiceTemplate(doctor,billId);
                        assert.equal(await invoice.defaultInvoiceTemplateId(doctor),'');
                    } finally { await db.closeDatabase(); }
                `, { ...env, DATABASE_URL: restricted.toString() });
            } finally { await clinicalOwner.end(); }
            assert.throws(() => execute(probe, { ...env, MINDSPINE_CLINICAL_MODE: "false" }), /clinical schema does not match/);
        });
    } finally {
        await runtime?.end();
        await owner?.end();
        if (started) command("pg_ctl", ["-D", data, "-w", "-m", "immediate", "stop"]);
        rmSync(directory, { recursive: true, force: true });
    }
});
