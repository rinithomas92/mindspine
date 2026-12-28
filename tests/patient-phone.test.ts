import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {phoneInput} from '../src/lib/phone';
import {authInput} from '../src/lib/auth-input';
delete process.env.DATABASE_URL;
delete process.env.VERCEL;
process.env.DATABASE_PATH=join(mkdtempSync(join(tmpdir(),'mindspine-phone-')),'test.sqlite');
const {one,run,closeDatabase}=await import('../src/lib/db');
const {createManagedUser}=await import('../src/lib/domain');
const {verifyPassword}=await import('../src/lib/password');
import type {User} from '../src/lib/types';
test('email-free patients have distinct normalized phone identities and password credentials',async()=>{
 await run("INSERT INTO users(id,name,email,password,role) VALUES ('admin','Admin','admin@example.test','unused','admin')");
 const actor=(await one<User>("SELECT * FROM users WHERE id='admin'"))!;
 for(const phone of ['9876543210','+44 7700 900123']) {
  const id=await createManagedUser(actor,{name:'Patient',email:'',phone,password:'Secure123',role:'patient',portalAccess:true});
  const row=(await one<User & {password:string}>('SELECT * FROM users WHERE id=?',id))!;
  assert.equal(row.email,''); assert.equal(row.phone,phoneInput.parse(phone)); assert.match(row.password,/^!phonehash:/); assert(verifyPassword(row.phone,row.password.slice('!phonehash:'.length))); assert(!verifyPassword('Secure123',row.password));
  assert.equal(authInput.parse({register:false,email:phone,password:'Secure123'}).email,row.phone);
 }
 await assert.rejects(()=>createManagedUser(actor,{name:'Duplicate',email:'',phone:'+919876543210',password:'Secure123',role:'patient'}),/already registered/);
 const disabledId=await createManagedUser(actor,{name:'No portal',email:'',phone:'+919876543211',password:'',role:'patient'});
 const disabled=(await one<{password:string}>('SELECT password FROM users WHERE id=?',disabledId))!;
 assert.equal(disabled.password,'!portal-disabled');
 assert(!verifyPassword('',disabled.password));
 assert(!verifyPassword('Secure123',disabled.password));
 const phoneCredentialId=await createManagedUser(actor,{name:'Phone credential',email:'',phone:'+919876543212',password:'short',role:'patient',portalAccess:true});
 assert.match((await one<{password:string}>('SELECT password FROM users WHERE id=?',phoneCredentialId))!.password,/^!phonehash:/);
 await assert.rejects(()=>createManagedUser(actor,{name:'Weak staff',email:'weak@example.test',phone:'',password:'short',role:'admin'}),/at least 8/);
 assert(!phoneInput.safeParse('').success); assert(!phoneInput.safeParse('+91').success);
 assert.equal(authInput.parse({register:false,email:'ADMIN@example.test',password:'Secure123'}).email,'admin@example.test');
 await closeDatabase();
});
