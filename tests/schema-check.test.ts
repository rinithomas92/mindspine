import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

delete process.env.DATABASE_URL;
delete process.env.VERCEL;
process.env.DATABASE_PATH=join(mkdtempSync(join(tmpdir(),'mindspine-schema-')),'test.sqlite');
const {initializeDatabase,run,one,closeDatabase}=await import('../src/lib/db');
const {verifyDatabaseSchema}=await import('../src/lib/schema-check');

test('schema check detects missing runtime columns without changing saved data',async()=>{
  try {
    await initializeDatabase();
    await run("INSERT INTO users(id,name,email,password,role) VALUES ('check-patient','Preserved patient','check@example.test','unused','patient')");
    assert.equal((await verifyDatabaseSchema()).tables,16);
    await run('ALTER TABLE users DROP COLUMN avatar');
    await assert.rejects(verifyDatabaseSchema(),/users\.avatar.*db:migrate/);
    assert.equal((await one<{name:string}>("SELECT name FROM users WHERE id='check-patient'"))?.name,'Preserved patient');
    await run("ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT ''");
    assert.equal((await verifyDatabaseSchema()).tables,16);
    await run('ALTER TABLE invoices DROP COLUMN presentation_snapshot');
    await assert.rejects(verifyDatabaseSchema(),/invoices\.presentation_snapshot/);
    await run("ALTER TABLE invoices ADD COLUMN presentation_snapshot TEXT NOT NULL DEFAULT ''");
    await run('DROP INDEX service_names');
    await assert.rejects(verifyDatabaseSchema(),/index.service_names/);
    await run('ALTER TABLE appointments DROP COLUMN duration_minutes');
    await assert.rejects(verifyDatabaseSchema(),/appointments.duration_minutes/);
  } finally {await closeDatabase();}
});
