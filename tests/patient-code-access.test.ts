import {after,test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {User} from '../src/lib/types';

delete process.env.DATABASE_URL;
delete process.env.VERCEL;
delete process.env.MINDSPINE_TENANT_ID;
process.env.MINDSPINE_CLINICAL_MODE='false';
const directory=mkdtempSync(join(tmpdir(),'mindspine-patient-code-'));
process.env.DATABASE_PATH=join(directory,'test.sqlite');
const {one,run,closeDatabase}=await import('../src/lib/db');
const {createManagedUser,takeRateLimit}=await import('../src/lib/domain');
const {issueAccessCode,redeemAccessCode}=await import('../src/lib/clinical-access');
const {verifyPassword}=await import('../src/lib/password');
after(async()=>{await closeDatabase();rmSync(directory,{recursive:true,force:true});});

test('patient code requires staff scope, expires, and is single use before password change',async()=>{
  await run("INSERT INTO users(id,name,email,password,role) VALUES ('admin','Admin','admin@example.test','hash','admin'),('doctor','Doctor','doctor@example.test','hash','practitioner'),('other','Other','other@example.test','hash','practitioner')");
  const doctor=(await one<User>("SELECT * FROM users WHERE id='doctor'"))!;
  const other=(await one<User>("SELECT * FROM users WHERE id='other'"))!;
  const patientId=await createManagedUser(doctor,{name:'Test Patient',email:'patient@example.test',role:'patient',phone:'+919876543210',password:'+919876543210',portalAccess:true});
  const before=(await one<{password:string}>('SELECT password FROM users WHERE id=?',patientId))!.password;
  assert.match(before,/^!phonehash:/);
  assert(verifyPassword('+919876543210',before.slice('!phonehash:'.length)));
  assert(!verifyPassword('+919876543210',before));
  await assert.rejects(issueAccessCode(other,patientId),/unavailable/);
  const expired=await issueAccessCode(doctor,patientId);
  const pending=(await one<{password:string}>('SELECT password FROM users WHERE id=?',patientId))!.password;
  assert(!pending.includes(expired));
  await run('UPDATE users SET password=? WHERE id=?',pending.replace(/^!setup:\d+:/,'!setup:1:'),patientId);
  assert.equal(await redeemAccessCode({email:'patient@example.test',code:expired}),undefined);
  const code=await issueAccessCode(doctor,patientId);
  const result=await redeemAccessCode({email:'patient@example.test',code});
  assert(result);
  assert.match(result.passwordHash,/^!phonehash:/);
  assert(!verifyPassword('+919876543210',result.passwordHash));
  assert.equal(await redeemAccessCode({email:'patient@example.test',code}),undefined);
});

test('code attempts are limited per identifier',async()=>{
  for(let attempt=0;attempt<10;attempt++) await takeRateLimit('setup:patient@example.test');
  await assert.rejects(takeRateLimit('setup:patient@example.test'),/Too many attempts/);
});
