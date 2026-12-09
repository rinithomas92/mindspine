import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {identifierIndexes,planIdentifierMigration} from '../src/lib/login-identifiers';
import {clinicalPatientInput} from '../src/lib/patient-input';

test('identifier preflight detects ambiguous identities including inactive legacy formats',()=>{
    const user={id:'a',role:'patient',phone:'9876543210',email:'A@example.test'};
    assert.equal(planIdentifierMigration([user])[0].phone,'+919876543210');
    assert.throws(()=>planIdentifierMigration([user,{...user,id:'b',phone:'+91 (98765) 43210',email:null}]),/a, b/);
    assert.throws(()=>planIdentifierMigration([user,{...user,id:'b',phone:'9876543211',email:'a@EXAMPLE.test'}]),/a, b/);
});
test('database constraints reject alternative formats without changing existing accounts',()=>{
    const db=new DatabaseSync(':memory:');
    db.exec('CREATE TABLE users(id TEXT PRIMARY KEY,role TEXT,phone TEXT,email TEXT);');
    db.exec(identifierIndexes);
    db.prepare('INSERT INTO users VALUES (?,?,?,?)').run('a','patient','+919876543210','a@example.test');
    assert.throws(()=>db.prepare('INSERT INTO users VALUES (?,?,?,?)').run('b','patient','9876543210',null),/UNIQUE/);
    assert.throws(()=>db.prepare('INSERT INTO users VALUES (?,?,?,?)').run('b','patient','9876543211','A@example.test'),/UNIQUE/);
    assert.equal(db.prepare('SELECT count(*) n FROM users').get()!.n,1);
    db.close();
});
test('clinical patient supports optional email and explicit portal access',()=>{
    const patient={name:'Patient',phone:'9876543210',email:''};
    assert.equal(clinicalPatientInput.parse(patient).portalAccess,false);
    assert(!clinicalPatientInput.safeParse({...patient,portalAccess:true,password:'weak'}).success);
    assert(clinicalPatientInput.safeParse({...patient,portalAccess:true,password:'SecurePass123'}).success);
    assert(!clinicalPatientInput.safeParse({...patient,phone:''}).success);
});

test('legacy identity migration rollback preserves passwords, access and all conflicting records', async()=>{
    const {mkdtempSync}=await import('node:fs');
    const {tmpdir}=await import('node:os');
    const {join}=await import('node:path');
    const {sqliteSchema,careLinksSchema,physioSchema}=await import('../src/lib/schema');
    delete process.env.DATABASE_URL;
    delete process.env.VERCEL;
    process.env.DATABASE_PATH=join(mkdtempSync(join(tmpdir(),'mindspine-identities-')),'legacy.sqlite');
    const db=new DatabaseSync(process.env.DATABASE_PATH);
    db.exec(sqliteSchema+careLinksSchema+physioSchema);
    db.exec("ALTER TABLE users ADD COLUMN specialty TEXT NOT NULL DEFAULT ''; ALTER TABLE users ADD COLUMN practitioner_logo TEXT NOT NULL DEFAULT '';");
    const insert=db.prepare('INSERT INTO users(id,name,email,password,role,phone,active) VALUES (?,?,?,?,?,?,?)');
    insert.run('a','Legacy','a@example.test','unchanged-password','patient','9876543210',1);
    insert.run('b','Conflict','b@example.test','!portal-disabled','patient','+919876543210',0);
    const before=db.prepare('SELECT * FROM users ORDER BY id').all();
    const store=await import('../src/lib/db');
    await assert.rejects(store.initializeDatabase(),/Conflicting account IDs: a, b/);
    assert.deepEqual(db.prepare('SELECT * FROM users ORDER BY id').all(),before);
    await store.closeDatabase();
    // Explicitly resolve the fixture's ownership conflict, then exercise a successful retry.
    db.prepare('UPDATE users SET phone=? WHERE id=?').run('9876543211','b');
    await store.initializeDatabase();
    const rows=db.prepare('SELECT id,phone,password,active FROM users ORDER BY id').all();
    assert.equal(rows[0].phone,'+919876543210');
    assert.equal(rows[0].password,'unchanged-password');
    assert.equal(rows[1].password,'!portal-disabled');
    assert.equal(rows[1].active,0);
    assert.throws(()=>insert.run('c','Duplicate',null,'unused','patient','9876543210',1),/UNIQUE/);
    await store.closeDatabase();
    db.close();
});
