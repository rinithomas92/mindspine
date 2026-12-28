import { readFileSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Pool } from "pg";
import { migratePostgresTenancy, migrateSqliteTenancy } from "../src/lib/tenant-migration";

const [flag, manifestPath, target, ...extra] = process.argv.slice(2);
if (process.env.VERCEL || flag !== "--apply" || !manifestPath || !["postgres", "sqlite"].includes(target) || extra.length)
    throw new Error("Use --apply <approved-manifest.json> <postgres|sqlite> from a controlled migration environment.");

const manifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
if (target === "postgres") {
    if (!process.env.TENANT_MIGRATION_DATABASE_URL) throw new Error("Set the dedicated migration connection explicitly.");
    const url = new URL(process.env.TENANT_MIGRATION_DATABASE_URL);
    if (url.searchParams.get("sslmode") === "require") url.searchParams.set("sslmode", "verify-full");
    const pool = new Pool({ connectionString: url.toString(), max: 1 });
    try {
        const client = await pool.connect();
        try { await migratePostgresTenancy(client, manifest); }
        finally { client.release(); }
    } finally { await pool.end(); }
} else {
    const path = process.env.TENANT_MIGRATION_DATABASE_PATH;
    if (!path || !statSync(path).isFile()) throw new Error("Set the path to an existing SQLite database explicitly.");
    const db = new DatabaseSync(path);
    try { await migrateSqliteTenancy(db, manifest); }
    finally { db.close(); }
}
console.log("Tenant migration committed.");
