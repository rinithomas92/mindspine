import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {User} from '../src/lib/types';

delete process.env.DATABASE_URL;
if (process.env.TEST_DISPOSABLE_DATABASE_URL) {
    const url=new URL(process.env.TEST_DISPOSABLE_DATABASE_URL);
    assert(url.pathname.startsWith('/mindspine_test_'),'Use an explicitly disposable test database.');
    process.env.DATABASE_URL=url.toString();
}
delete process.env.VERCEL;
process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(),'mindspine-slots-')), 'db.sqlite');
const {all,run,one,closeDatabase,initializeDatabase} = await import('../src/lib/db');
const {saveAvailability} = await import('../src/lib/availability');

test('availability batches reject overlaps without partial writes and serialize concurrent saves', async () => {
    await initializeDatabase();
    await run("INSERT INTO users(id,name,email,password,role) VALUES ('legacy','Preserved legacy patient','legacy@example.test','!portal-disabled','patient')");
    await run('ALTER TABLE slots DROP COLUMN duration_minutes');
    await run('ALTER TABLE appointments DROP COLUMN duration_minutes');
    await closeDatabase();
    await initializeDatabase();
    assert.equal((await one<{password:string}>("SELECT password FROM users WHERE id='legacy'"))!.password,'!portal-disabled');
    const {verifyDatabaseSchema}=await import('../src/lib/schema-check');
    assert.equal((await verifyDatabaseSchema()).tables,16);
    await run("INSERT INTO users(id,name,email,password,role) VALUES ('c','Clinician','c@example.test','unused','practitioner')");
    const clinician = (await one<User>("SELECT * FROM users WHERE id='c'"))!;
    const first = Math.ceil(Date.now()/900000)*900000 + 86400000;
    const slot = (offset:number) => ({startsAt:new Date(first+offset*60000).toISOString(),durationMinutes:30});
    const save = (...offsets:number[]) => saveAvailability(clinician,{practitionerId:'c',slots:offsets.map(slot)});
    await save(60);
    const auditsBefore=(await all('SELECT id FROM audit')).length;
    await save(60);
    assert.equal((await all('SELECT id FROM audit')).length,auditsBefore);
    await assert.rejects(save(0,75),/overlaps/);
    assert.equal((await all('SELECT id FROM slots')).length,1);
    const competing = await Promise.allSettled([save(120),save(135)]);
    assert.equal(competing.filter(result=>result.status==='fulfilled').length,1);
    await save(competing[0].status==='fulfilled'?120:135);
    assert.equal((await all('SELECT id FROM slots')).length,2);
    const repeated=await Promise.allSettled([save(240),save(240)]);
    assert(repeated.every(result=>result.status==='fulfilled'));
    assert.equal((await all('SELECT id FROM slots')).length,3);
    await assert.rejects(saveAvailability(clinician,{practitionerId:'c',slots:[{...slot(240),durationMinutes:60}]}),/duplicate/);
    await saveAvailability(clinician,{practitionerId:'c',slots:Array.from({length:371},(_,day)=>slot(1440*(day+2)))});
    assert.equal((await all('SELECT id FROM slots')).length,374);
    await run('DROP INDEX service_names');
    await assert.rejects(verifyDatabaseSchema(),/index.service_names/);
    await run('ALTER TABLE appointments DROP COLUMN duration_minutes');
    await assert.rejects(verifyDatabaseSchema(),/appointments.duration_minutes/);
    await closeDatabase();
});
