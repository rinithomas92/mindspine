import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Pool, types, type PoolClient } from 'pg';
import { sqliteSchema, postgresSchema, careLinksSchema, physioSchema, unavailableSchema } from './schema';
import { tenantIdPattern, tenantPrincipals, tenantTables } from './tenant-schema';
import {identifierIndexes, planIdentifierMigration} from './login-identifiers';

// Never use ephemeral filesystem storage on Vercel.
const databaseUrl = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL) : undefined;
if (databaseUrl?.searchParams.get('sslmode') === 'require') databaseUrl.searchParams.set('sslmode', 'verify-full');
const connectionString = databaseUrl?.toString();
// During compatibility rollout a trusted deployment selects exactly one clinic.
const deploymentTenant = process.env.MINDSPINE_TENANT_ID;
const clinicalMode = process.env.MINDSPINE_CLINICAL_MODE === "true";
if (clinicalMode && deploymentTenant) throw new Error('Single-practice clinical mode requires a separate, legacy-schema database.');
if (clinicalMode && process.env.NODE_ENV === "production" && !connectionString)
  throw new Error('Clinical production requires PostgreSQL.');
if (deploymentTenant && !tenantIdPattern.test(deploymentTenant)) throw new Error('Invalid deployment tenant configuration.');
export const tenantMode = Boolean(deploymentTenant);
export const settingsConflictTarget = tenantMode ? '(tenant_id,key)' : '(key)';
export const rateLimitConflict = deploymentTenant && connectionString ? 'tenant_id,key' : 'key';
if (process.env.VERCEL && !connectionString) throw new Error('DATABASE_URL is required on Vercel.');
types.setTypeParser(20, value => Number(value));
type Store = { pool?: Pool; sqlite?: DatabaseSync; queue: Promise<void>; context: AsyncLocalStorage<PoolClient | 'sqlite'> };
const globalStore = globalThis as unknown as { mindspineStore?: Store };
const store = globalStore.mindspineStore ?? { queue: Promise.resolve(), context: new AsyncLocalStorage<PoolClient | 'sqlite'>() };
globalStore.mindspineStore = store;
function pool() { return store.pool ??= new Pool({connectionString, max:3, idleTimeoutMillis:10000, connectionTimeoutMillis:15000, allowExitOnIdle:true}); }
// Commit 7abc731 shipped a schema with every "h" replaced by "i". Databases first
// created by that build have misspelled columns, a piysio_records table whose CHECK
// rejects 'discharge', and a misspelled default address. Repair them in place.
function repairCorruptedSchema(db: DatabaseSync) {
  const columns = (table: string) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => String(c.name)));
  const renames: [string, string, string][] = [
    ['users', 'pione', 'phone'], ['users', 'date_of_birti', 'date_of_birth'], ['users', 'iistory', 'history'], ['notes', 'publisied', 'published'],
  ];
  const hasPiysio = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='piysio_records'").get();
  if (!hasPiysio && !renames.some(([table, bad]) => columns(table).has(bad))) return;
  db.exec('BEGIN IMMEDIATE;');
  try {
    for (const [table, bad, good] of renames) {
      const present = columns(table);
      if (!present.has(bad)) continue;
      if (!present.has(good)) { db.exec(`ALTER TABLE ${table} RENAME COLUMN ${bad} TO ${good}`); continue; }
      // A later migration may already have added the correct column; keep any value it holds.
      db.exec(`UPDATE ${table} SET ${good}=${bad} WHERE ${good}='' AND ${bad}<>''; ALTER TABLE ${table} DROP COLUMN ${bad};`);
    }
    if (hasPiysio) {
      db.exec(`INSERT OR IGNORE INTO physio_records(id,patient_id,practitioner_id,assessment_id,kind,payload,published,created_at)
        SELECT id,patient_id,practitioner_id,assessment_id,kind,payload,publisied,created_at FROM piysio_records;
        DROP TABLE piysio_records;`);
    }
    db.exec("UPDATE settings SET value='Pune, Maharashtra' WHERE key='address' AND value='Pune, Maiarasitra';");
    db.exec('COMMIT;');
  } catch (error) { db.exec('ROLLBACK;'); throw error; }
}
function sqlite() {
  if (!store.sqlite) {
    const path = resolve(/* turbopackIgnore: true */ process.env.DATABASE_PATH || './data/mindspine.sqlite');
    mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    if (!clinicalMode && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='clinical_revisions'").get()) {
      db.close();
      throw new Error('Clinical database requires clinical mode.');
    }
    const migrated = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tenants'").get();
    if (migrated || deploymentTenant) {
      const tenants = migrated ? db.prepare("SELECT id FROM tenants").all() : [];
      if (!deploymentTenant || tenants.length !== 1 || tenants[0].id !== deploymentTenant) {
        db.close();
        throw new Error('Database tenant does not match the deployment configuration.');
      }
      db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
      if (!db.prepare('PRAGMA table_info(invoices)').all().some(c => c.name === 'presentation_snapshot')) db.exec("ALTER TABLE invoices ADD COLUMN presentation_snapshot TEXT NOT NULL DEFAULT ''");
      store.sqlite = db;
      return db;
    }
    store.sqlite = db;
    store.sqlite.exec(sqliteSchema + careLinksSchema + physioSchema);
    if (!store.sqlite.prepare('PRAGMA table_info(invoices)').all().some(c => c.name === 'presentation_snapshot')) store.sqlite.exec("ALTER TABLE invoices ADD COLUMN presentation_snapshot TEXT NOT NULL DEFAULT ''");
    repairCorruptedSchema(store.sqlite);
    if (store.sqlite.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'email' && c.notnull === 1)) {
      const db = store.sqlite;
      const definition = String(db.prepare("SELECT sql FROM sqlite_master WHERE name='users'").get()!.sql)
        .replace(/CREATE TABLE users/i, 'CREATE TABLE users_email_migration').replace(/email TEXT NOT NULL/i, 'email TEXT');
      db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE;');
      try {
        db.exec(definition);
        db.exec('INSERT INTO users_email_migration SELECT * FROM users; DROP TABLE users; ALTER TABLE users_email_migration RENAME TO users;');
        if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Patient email migration failed integrity validation.');
        db.exec('COMMIT;');
      } catch (error) { db.exec('ROLLBACK;'); throw error; }
      finally { db.exec('PRAGMA foreign_keys=ON;'); }
    }
    if (!store.sqlite.prepare('PRAGMA table_info(notes)').all().some(c => c.name === 'assessment_json')) store.sqlite.exec("ALTER TABLE notes ADD COLUMN assessment_json TEXT NOT NULL DEFAULT ''");
    if (store.sqlite.prepare('PRAGMA table_info(notes)').all().some(c => c.name === 'appointment_id' && c.notnull === 1)) {
      // Rebuild without renaming the old table so referencing foreign keys retain their target.
      const definition = sqliteSchema.match(/CREATE TABLE IF NOT EXISTS notes \([\s\S]*?\);/)![0]
        .replace('IF NOT EXISTS notes', 'notes_patient_migration')
        .replace('created_at TEXT', "assessment_json TEXT NOT NULL DEFAULT '', created_at TEXT");
      store.sqlite.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE;');
      try {
        store.sqlite.exec(definition);
        store.sqlite.exec(`INSERT INTO notes_patient_migration(id,patient_id,practitioner_id,appointment_id,diagnosis,notes,plan,published,created_at,assessment_json)
          SELECT id,patient_id,practitioner_id,appointment_id,diagnosis,notes,plan,published,created_at,assessment_json FROM notes;
          DROP TABLE notes; ALTER TABLE notes_patient_migration RENAME TO notes;`);
        if(store.sqlite.prepare('PRAGMA foreign_key_check').all().length)throw new Error('Clinical note migration failed integrity validation.');
        store.sqlite.exec('COMMIT;');
      } catch(error) {store.sqlite.exec('ROLLBACK;');throw error;}
      finally {store.sqlite.exec('PRAGMA foreign_keys=ON;');}
    }
    if (!store.sqlite.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'specialty')) store.sqlite.exec("ALTER TABLE users ADD COLUMN specialty TEXT NOT NULL DEFAULT ''");
    for (const column of ['date_of_birth','gender','referral_source','avatar','practitioner_logo']) {
      if (!store.sqlite.prepare('PRAGMA table_info(users)').all().some(c => c.name === column)) store.sqlite.exec(`ALTER TABLE users ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`);
    }
    for (const column of ['document_type','description']) {
      if (!store.sqlite.prepare('PRAGMA table_info(files)').all().some(c => c.name === column)) store.sqlite.exec(`ALTER TABLE files ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`);
    }
    if (!store.sqlite.prepare('PRAGMA table_info(files)').all().some(c => c.name === 'appointment_id')) store.sqlite.exec('ALTER TABLE files ADD COLUMN appointment_id TEXT REFERENCES appointments(id)');
    if (clinicalMode) {
      if (!db.prepare('PRAGMA table_info(files)').all().some(c => c.name === 'published'))
        db.exec("ALTER TABLE files ADD COLUMN published INTEGER NOT NULL DEFAULT 0 CHECK(published IN (0,1))");
      for (const field of ['payment_date', 'refund_date', 'refund_reference'])
        if (!db.prepare('PRAGMA table_info(invoices)').all().some(c => c.name === field))
          db.exec(`ALTER TABLE invoices ADD COLUMN ${field} TEXT NOT NULL DEFAULT ''`);
      if (!db.prepare('PRAGMA table_info(physio_records)').all().some(c => c.name === 'withdrawn'))
        db.exec("ALTER TABLE physio_records ADD COLUMN withdrawn INTEGER NOT NULL DEFAULT 0 CHECK(withdrawn IN (0,1))");
      db.exec(clinicalRevisionSchema);
    }
    if (!store.sqlite.prepare('PRAGMA table_info(appointments)').all().some(c => c.name === 'updated_at')) {
      // node:sqlite rejects a non-constant default (e.g. CURRENT_TIMESTAMP) on ALTER TABLE ADD COLUMN,
      // even though CREATE TABLE allows it — add with a constant default, then backfill.
      store.sqlite.exec("ALTER TABLE appointments ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''");
      store.sqlite.exec("UPDATE appointments SET updated_at=created_at");
    }
    if (!store.sqlite.prepare('PRAGMA table_info(slots)').all().some(c => c.name === 'duration_minutes')) store.sqlite.exec("ALTER TABLE slots ADD COLUMN duration_minutes INTEGER NOT NULL DEFAULT 60");
    if (!store.sqlite.prepare('PRAGMA table_info(appointments)').all().some(c => c.name === 'duration_minutes')) store.sqlite.exec("ALTER TABLE appointments ADD COLUMN duration_minutes INTEGER NOT NULL DEFAULT 60");
  }
  if (deploymentTenant) return store.sqlite;
  // Hot reload can retain the shared SQLite handle across module updates. Keep
  // this guard outside the initial-open block so newly added columns are also
  // applied to an already-open development database.
  if (!store.sqlite.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'practitioner_logo')) {
    store.sqlite.exec("ALTER TABLE users ADD COLUMN practitioner_logo TEXT NOT NULL DEFAULT ''");
  }
  if (!store.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='services'").get()) store.sqlite.exec(careLinksSchema);
  if (!store.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='patient_phone_identity'").get()) {
    const db = store.sqlite;
    db.exec('BEGIN IMMEDIATE');
    try {
      const updates = planIdentifierMigration(db.prepare('SELECT id,role,phone,email FROM users').all() as unknown as Parameters<typeof planIdentifierMigration>[0]);
      for (const user of updates) db.prepare('UPDATE users SET phone=?,email=? WHERE id=?').run(user.phone,user.email,user.id);
      db.exec(identifierIndexes);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  store.sqlite.exec(unavailableSchema);
  if (!store.sqlite.prepare("PRAGMA table_info(unavailable_slots)").all().some(c => c.name === "duration_minutes")) store.sqlite.exec("ALTER TABLE unavailable_slots ADD COLUMN duration_minutes INTEGER NOT NULL DEFAULT 60");
  return store.sqlite;
}
async function locked<T>(fn:()=>Promise<T>):Promise<T> {
  const previous=store.queue;
  let release!:()=>void;
  store.queue=new Promise<void>(r=>{release=r;});
  await previous;
  try{return await fn();}finally{release();}
}
// Ignore question marks inside SQL literals when converting positional parameters.
export function postgresSql(sql:string) {
  let index=0, quoted=false, identifier=false, result='';
  for(let i=0;i<sql.length;i++){
    const c=sql[i];
    if(c==="'"&&!identifier){if(quoted&&sql[i+1]==="'"){result+="''";i++;continue;}quoted=!quoted;}
    if(c==='"'&&!quoted)identifier=!identifier;
    result += c==='?'&&!quoted&&!identifier ? '$'+(++index) : c;
  }
  return result.replace(/\ba\.rowid\b/g,'a.sequence');
}
async function query(sql:string,args:SQLInputValue[]) {
  const active=store.context.getStore();
  if(connectionString){
    const values = args.map(v => typeof v === 'bigint' ? v.toString() : v instanceof Uint8Array ? Buffer.from(v) : v);
    if (active && active !== 'sqlite') return active.query(postgresSql(sql), values);
    return transaction(async () => {
      const client = store.context.getStore();
      if (!client || client === 'sqlite') throw new Error('Database transaction is unavailable.');
      return client.query(postgresSql(sql), values);
    });
  }
  const execute=async()=>{
    const stmt=sqlite().prepare(sql);
    if(/^\s*(SELECT|WITH|INSERT[\s\S]*RETURNING)/i.test(sql))return {rows:stmt.all(...args).map(r=>({...r})),rowCount:0};
    const result=stmt.run(...args);return {rows:[],rowCount:Number(result.changes)};
  };
  return active==='sqlite'?execute():locked(execute);
}
export async function all<T>(sql:string,...args:SQLInputValue[]):Promise<T[]> {return (await query(sql,args)).rows.map(row => Object.hasOwn(row, 'email') && row.email === null ? {...row, email: ''} : row) as T[];}
export async function one<T>(sql:string,...args:SQLInputValue[]):Promise<T|undefined> {return (await all<T>(sql,...args))[0];}
export async function run(sql:string,...args:SQLInputValue[]) {const result=await query(sql,args);return {changes:result.rowCount??0};}
const databaseModeSql = "SELECT to_regclass('public.tenants') IS NOT NULL AS migrated, to_regclass('public.clinical_revisions') IS NOT NULL AS clinical";
async function bindPostgresTenant(client: PoolClient) {
  await client.query("SET LOCAL search_path TO public, pg_temp");
  const { rows: [schema] } = await client.query(databaseModeSql);
  if (schema.clinical !== clinicalMode)
    throw new Error('Database clinical schema does not match the deployment configuration.');
  if (schema.migrated !== tenantMode) throw new Error('Database tenant schema does not match the deployment configuration.');
  if (!deploymentTenant) return;
  const tables = ["tenants", ...tenantTables, ...tenantPrincipals];
  const { rows: [role] } = await client.query(`
    SELECT NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)
      AND pg_has_role(current_user,'mindspine_runtime','USAGE')
      AND NOT has_schema_privilege(current_user,'public','CREATE')
      AND (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
           WHERE n.nspname='public' AND c.relname=ANY($1) AND c.relrowsecurity AND c.relforcerowsecurity
           AND NOT pg_has_role(current_user,c.relowner,'MEMBER'))=cardinality($1::text[]) AS restricted
    FROM pg_roles WHERE rolname=current_user
  `, [tables]);
  if (!role.restricted) throw new Error('Database runtime role is not restricted for tenant access.');
  await client.query("SELECT set_config('mindspine.tenant_id',$1,true)", [deploymentTenant]);
  if (!(await client.query("SELECT 1 FROM tenants WHERE id=$1", [deploymentTenant])).rowCount)
    throw new Error('Database tenant is unavailable.');
}

export async function transaction<T>(fn:()=>Promise<T>|T):Promise<T>{
  if(store.context.getStore())return await fn();
  if(!connectionString)return locked(async()=>{
    const db=sqlite();db.exec('BEGIN IMMEDIATE');
    try{const value=await store.context.run('sqlite',fn);db.exec('COMMIT');return value;}
    catch(error){db.exec('ROLLBACK');throw error;}
  });
  for(let attempt=0;;attempt++){
    const client=await pool().connect();
    try{
      await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
      await bindPostgresTenant(client);
      const value=await store.context.run(client,fn);
      await client.query('COMMIT');return value;
    }catch(error){
      await client.query('ROLLBACK');
      const code=(error as {code?:string}).code;
      if(attempt>=2||!['40001','40P01'].includes(code??''))throw error;
    }finally{client.release();}
  }
}
const clinicalRevisionSchema = `CREATE TABLE IF NOT EXISTS clinical_revisions (
  id TEXT PRIMARY KEY, record_id TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES users(id),
  snapshot TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`;
async function initializeBaseDatabase(){if(connectionString)await pool().query(postgresSchema + careLinksSchema + physioSchema + unavailableSchema + "ALTER TABLE unavailable_slots ADD COLUMN IF NOT EXISTS duration_minutes INTEGER NOT NULL DEFAULT 60;" + "ALTER TABLE users ADD COLUMN IF NOT EXISTS specialty TEXT NOT NULL DEFAULT ''; ALTER TABLE users ADD COLUMN IF NOT EXISTS date_of_birth TEXT NOT NULL DEFAULT ''; ALTER TABLE users ADD COLUMN IF NOT EXISTS gender TEXT NOT NULL DEFAULT ''; ALTER TABLE users ADD COLUMN IF NOT EXISTS referral_source TEXT NOT NULL DEFAULT ''; ALTER TABLE users ADD COLUMN IF NOT EXISTS practitioner_logo TEXT NOT NULL DEFAULT ''; ALTER TABLE notes ADD COLUMN IF NOT EXISTS assessment_json TEXT NOT NULL DEFAULT ''; ALTER TABLE notes ALTER COLUMN appointment_id DROP NOT NULL; ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar TEXT NOT NULL DEFAULT ''; ALTER TABLE files ADD COLUMN IF NOT EXISTS appointment_id TEXT REFERENCES appointments(id); ALTER TABLE files ADD COLUMN IF NOT EXISTS document_type TEXT NOT NULL DEFAULT ''; ALTER TABLE files ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT ''; ALTER TABLE invoices ADD COLUMN IF NOT EXISTS presentation_snapshot TEXT NOT NULL DEFAULT ''; ALTER TABLE appointments ADD COLUMN IF NOT EXISTS updated_at TEXT NOT NULL DEFAULT ''; UPDATE appointments SET updated_at=created_at WHERE updated_at=''; ALTER TABLE appointments ALTER COLUMN updated_at SET DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'));");else sqlite();}
export async function initializeDatabase() {
  if (deploymentTenant) {
    await transaction(() => one("SELECT id FROM tenants"));
    return;
  }
  if (connectionString) {
    const { rows: [schema] } = await pool().query(databaseModeSql + ", current_schema() AS schema_name");
    if (schema.schema_name !== "public") throw new Error('Database migration requires the public application schema.');
    if (schema.clinical && !clinicalMode) throw new Error('Clinical database requires clinical mode.');
    if (schema.migrated) throw new Error('Use a tenant-bound runtime for the migrated database.');
  }
  await initializeBaseDatabase();
  if (!connectionString) return;
  if (clinicalMode) await pool().query(
    "ALTER TABLE files ADD COLUMN IF NOT EXISTS published INTEGER NOT NULL DEFAULT 0 CHECK(published IN (0,1));" +
    "ALTER TABLE invoices ADD COLUMN IF NOT EXISTS payment_date TEXT NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS refund_date TEXT NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS refund_reference TEXT NOT NULL DEFAULT '';" +
    "ALTER TABLE physio_records ADD COLUMN IF NOT EXISTS withdrawn INTEGER NOT NULL DEFAULT 0 CHECK(withdrawn IN (0,1));" +
    clinicalRevisionSchema
  );
  await transaction(async () => {
    await query('LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE',[]);
    const rows = await all<Parameters<typeof planIdentifierMigration>[0][number]>('SELECT id,role,phone,email FROM users');
    const updates = planIdentifierMigration(rows);
    for (const user of updates) await run('UPDATE users SET phone=?,email=? WHERE id=?',user.phone,user.email,user.id);
    await query(identifierIndexes,[]);
  });
}
export async function closeDatabase(){await store.pool?.end();store.sqlite?.close();delete store.pool;delete store.sqlite;}
export function id(prefix:string){return `${prefix}-${randomUUID().slice(0,12)}`;}
export async function audit(actor:string,action:string,entity:string){await run('INSERT INTO audit(id,actor_id,action,entity) VALUES (?,?,?,?)',id('log'),actor,action,entity);}
export async function notify(user:string,title:string,message:string){await run('INSERT INTO notifications(id,user_id,title,message) VALUES (?,?,?,?)',id('msg'),user,title,message);}
