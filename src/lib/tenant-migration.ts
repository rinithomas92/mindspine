import { DatabaseSync } from "node:sqlite";
import type { PoolClient } from "pg";
import { z } from "zod";
import { canonicalPhoneSql } from "./login-identifiers";
import {
    legacyPrincipalBackfill, projectTenantPrincipal, tenantPrincipals, tenantPrincipalSchema,
    tenantIdPattern, tenantReferences, tenantTables,
} from "./tenant-schema";

const approvalSchema = z.object({
    tenantId: z.string().regex(tenantIdPattern),
    confirmSinglePractice: z.literal(true),
    principals: z.array(z.object({ id: z.string().min(1), role: z.enum(["admin", "practitioner", "patient"]) })),
    rowCounts: z.record(z.enum(tenantTables), z.number().int().nonnegative()),
});
type Approval = z.infer<typeof approvalSchema>;
type Row = Record<string, unknown>;
type Read = (sql: string) => Promise<Row[]>;

async function validateOwnership(read: Read, approval: Approval) {
    const principals = await read("SELECT id,role FROM users");
    const approved = new Map(approval.principals.map(({ id, role }) => [id, role]));
    if (approved.size !== approval.principals.length || principals.length !== approved.size ||
        principals.some(row => approved.get(String(row.id)) !== row.role)) {
        throw new Error("Legacy principal inventory differs from the approved ownership manifest.");
    }
    for (const table of tenantTables) {
        const [row] = await read(`SELECT count(*) AS count FROM ${table}`);
        if (Number(row.count) !== approval.rowCounts[table])
            throw new Error(`Legacy row count differs from the approved manifest for ${table}.`);
    }
    for (const [table, columns, parent, keys] of tenantReferences) {
        const childColumns = columns.split(", ");
        const parentColumns = keys.split(", ");
        const match = childColumns.map((column, index) => `p.${parentColumns[index]}=c.${column}`).join(" AND ");
        const present = childColumns.map(column => `c.${column} IS NOT NULL`).join(" AND ");
        const invalid = await read(`SELECT 1 FROM ${table} c WHERE ${present} AND NOT EXISTS (SELECT 1 FROM ${parent} p WHERE ${match}) LIMIT 1`);
        if (invalid.length) throw new Error(`Invalid legacy relationship: ${table}.${columns} -> ${parent}.`);
    }
    const patientTables = ["appointments", "notes", "invoices", "files", "care_links", "physio_records"];
    const clinicianColumns = [
        ["slots", "practitioner_id"], ["unavailable_slots", "practitioner_id"], ["appointments", "practitioner_id"],
        ["notes", "practitioner_id"], ["care_links", "clinician_id"], ["service_catalogs", "practitioner_id"],
        ["services", "practitioner_id"], ["physio_records", "practitioner_id"],
    ];
    for (const [table, column, role] of [
        ...patientTables.map(table => [table, "patient_id", "patient"]),
        ...clinicianColumns.map(([table, column]) => [table, column, "practitioner"]),
    ]) {
        const invalid = await read(`SELECT 1 FROM ${table} r JOIN users u ON u.id=r.${column} WHERE u.role<>'${role}' LIMIT 1`);
        if (invalid.length) throw new Error(`Invalid legacy role for ${table}.${column}.`);
    }
}

const newPrincipal = { tenant: "NEW.tenant_id", id: "NEW.id", role: "NEW.role", active: "NEW.active", password: "NEW.password" };
const syncPrincipal = projectTenantPrincipal(newPrincipal, "DO UPDATE SET active=excluded.active");
const tenantSetting = "NULLIF(current_setting('mindspine.tenant_id', true), '')";

export async function migratePostgresTenancy(client: PoolClient, input: unknown) {
    const approval = approvalSchema.parse(input);
    await client.query("BEGIN");
    try {
        const { rows: [schema] } = await client.query("SELECT current_schema() AS name");
        if (schema.name !== "public") throw new Error("Tenant migration requires the public application schema.");
        if ((await client.query("SELECT to_regclass('public.clinical_revisions') IS NOT NULL AS clinical")).rows[0].clinical)
            throw new Error("Single-practice clinical data requires a separately reviewed tenant migration.");
        await client.query(`LOCK TABLE ${tenantTables.join(", ")} IN ACCESS EXCLUSIVE MODE`);
        await validateOwnership(async sql => (await client.query(sql)).rows, approval);
        await client.query("CREATE TABLE tenants (id TEXT PRIMARY KEY)");
        await client.query("INSERT INTO tenants (id) VALUES ($1)", [approval.tenantId]);
        for (const table of tenantTables) {
            await client.query(`ALTER TABLE ${table} ADD COLUMN tenant_id TEXT REFERENCES tenants(id)`);
            await client.query(`UPDATE ${table} SET tenant_id=$1`, [approval.tenantId]);
            await client.query(`ALTER TABLE ${table} ALTER COLUMN tenant_id SET NOT NULL,
                ALTER COLUMN tenant_id SET DEFAULT ${tenantSetting}`);
            await client.query(`CREATE INDEX ${table}_tenant_idx ON ${table}(tenant_id)`);
        }
        await client.query(`
            ALTER TABLE users ADD UNIQUE (tenant_id,id);
            ALTER TABLE appointments ADD UNIQUE (tenant_id,id,patient_id);
            ALTER TABLE notes ADD UNIQUE (tenant_id,id,patient_id);
            ALTER TABLE users DROP CONSTRAINT IF EXISTS users_email_key;
            DROP INDEX IF EXISTS patient_phone_identity;
            DROP INDEX IF EXISTS email_identity;
            CREATE UNIQUE INDEX patient_phone_identity ON users(tenant_id,(${canonicalPhoneSql})) WHERE role='patient' AND phone<>'';
            CREATE UNIQUE INDEX email_identity ON users(tenant_id,lower(trim(email))) WHERE email IS NOT NULL AND trim(email)<>'';
            ALTER TABLE settings DROP CONSTRAINT settings_pkey, ADD PRIMARY KEY (tenant_id,key);
            ALTER TABLE rate_limits DROP CONSTRAINT rate_limits_pkey, ADD PRIMARY KEY (tenant_id,key);
        `);
        for (const [table, columns, parent, keys] of tenantReferences)
            await client.query(`ALTER TABLE ${table} ADD FOREIGN KEY (tenant_id,${columns}) REFERENCES ${parent}(tenant_id,${keys})`);
        await client.query(tenantPrincipalSchema + legacyPrincipalBackfill);
        await client.query(`
            CREATE FUNCTION sync_legacy_tenant_principal() RETURNS trigger LANGUAGE plpgsql
            SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
            BEGIN
                IF TG_OP='UPDATE' THEN
                    IF OLD.role<>NEW.role OR OLD.id<>NEW.id OR OLD.tenant_id<>NEW.tenant_id THEN
                        RAISE EXCEPTION 'Legacy principal ownership is immutable';
                    END IF;
                END IF;
                ${syncPrincipal}
                RETURN NEW;
            END $$;
            REVOKE ALL ON FUNCTION sync_legacy_tenant_principal() FROM PUBLIC;
            CREATE TRIGGER sync_legacy_principal AFTER INSERT OR UPDATE OF active,password,role,id,tenant_id
            ON users FOR EACH ROW EXECUTE FUNCTION sync_legacy_tenant_principal();
        `);
        const { rowCount } = await client.query("SELECT 1 FROM pg_roles WHERE rolname='mindspine_runtime'");
        if (!rowCount) await client.query("CREATE ROLE mindspine_runtime NOLOGIN");
        const { rows: [role] } = await client.query(`SELECT rolcanlogin, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication,
            EXISTS(SELECT 1 FROM pg_auth_members WHERE member=r.oid) AS inherits_role
            FROM pg_roles r WHERE rolname='mindspine_runtime'`);
        if (Object.values(role).some(Boolean)) throw new Error("mindspine_runtime already exists with unexpected privileges.");
        await client.query("GRANT USAGE ON SCHEMA public TO mindspine_runtime");
        await client.query("GRANT USAGE ON SEQUENCE audit_sequence_seq TO mindspine_runtime");
        for (const table of ["tenants", ...tenantTables, ...tenantPrincipals]) {
            const tenantColumn = table === "tenants" ? "id" : "tenant_id";
            await client.query(`
                ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
                ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;
                CREATE POLICY tenant_access ON ${table} FOR ALL
                    USING (${tenantColumn}=${tenantSetting}) WITH CHECK (${tenantColumn}=${tenantSetting});
                REVOKE ALL ON ${table} FROM PUBLIC, mindspine_runtime;
                GRANT SELECT ON ${table} TO mindspine_runtime;
            `);
        }
        await client.query(`GRANT INSERT, UPDATE, DELETE ON ${tenantTables.join(", ")} TO mindspine_runtime`);
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    }
}

// SQLite intentionally hosts one clinic per file. PostgreSQL provides shared-database RLS.
export async function migrateSqliteTenancy(db: DatabaseSync, input: unknown) {
    const approval = approvalSchema.parse(input);
    db.exec("PRAGMA foreign_keys=ON; BEGIN IMMEDIATE");
    try {
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='clinical_revisions'").get())
            throw new Error("Single-practice clinical data requires a separately reviewed tenant migration.");
        await validateOwnership(async sql => db.prepare(sql).all(), approval);
        db.exec("CREATE TABLE tenants (id TEXT PRIMARY KEY)");
        db.prepare("INSERT INTO tenants(id) VALUES (?)").run(approval.tenantId);
        for (const table of tenantTables) {
            db.exec(`ALTER TABLE ${table} ADD COLUMN tenant_id TEXT NOT NULL DEFAULT '${approval.tenantId}';
                CREATE TRIGGER ${table}_tenant_insert BEFORE INSERT ON ${table}
                WHEN NEW.tenant_id<>'${approval.tenantId}' BEGIN SELECT RAISE(ABORT, 'Invalid database tenant'); END;
                CREATE TRIGGER ${table}_tenant_update BEFORE UPDATE OF tenant_id ON ${table}
                WHEN NEW.tenant_id<>OLD.tenant_id BEGIN SELECT RAISE(ABORT, 'Tenant ownership is immutable'); END;`);
        }
        db.exec(`
            CREATE UNIQUE INDEX users_tenant_principal ON users(tenant_id,id);
            ${tenantPrincipalSchema}
            ${legacyPrincipalBackfill}
            CREATE TRIGGER tenants_single_file_insert BEFORE INSERT ON tenants BEGIN
                SELECT RAISE(ABORT, 'SQLite supports one tenant per database file');
            END;
            CREATE TRIGGER tenants_single_file_update BEFORE UPDATE ON tenants BEGIN
                SELECT RAISE(ABORT, 'SQLite tenant ownership is immutable');
            END;
            CREATE TRIGGER tenants_single_file_delete BEFORE DELETE ON tenants BEGIN
                SELECT RAISE(ABORT, 'SQLite tenant ownership is immutable');
            END;
            CREATE TRIGGER legacy_principal_immutable BEFORE UPDATE OF id,role ON users
                WHEN NEW.id<>OLD.id OR NEW.role<>OLD.role
                BEGIN SELECT RAISE(ABORT, 'Legacy principal ownership is immutable'); END;
            CREATE TRIGGER sync_legacy_principal_insert AFTER INSERT ON users BEGIN ${syncPrincipal} END;
            CREATE TRIGGER sync_legacy_principal_update AFTER UPDATE OF active,password ON users BEGIN ${syncPrincipal} END;
        `);
        for (const [table, columns, parent, keys] of tenantReferences) {
            const childColumns = columns.split(", ");
            const parentColumns = keys.split(", ");
            const match = childColumns.map((column, index) => `p.${parentColumns[index]}=NEW.${column}`).join(" AND ");
            const present = childColumns.map(column => `NEW.${column} IS NOT NULL`).join(" AND ");
            for (const operation of ["INSERT", "UPDATE"] as const) {
                db.exec(`CREATE TRIGGER ${table}_${childColumns[0]}_${operation.toLowerCase()}_tenant_ref BEFORE ${operation} ON ${table}
                    WHEN ${present} AND NOT EXISTS (SELECT 1 FROM ${parent} p WHERE p.tenant_id=NEW.tenant_id AND ${match})
                    BEGIN SELECT RAISE(ABORT, 'Invalid tenant relationship'); END;`);
            }
        }
        if (db.prepare("PRAGMA foreign_key_check").all().length) throw new Error("SQLite foreign key validation failed.");
        db.exec("COMMIT");
    } catch (error) {
        db.exec("ROLLBACK");
        throw error;
    }
}
