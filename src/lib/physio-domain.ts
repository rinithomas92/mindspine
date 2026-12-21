import { clinicalMode } from "./clinical-access";
import {one,run,transaction,id,audit,notify} from './db';
import {authorize,canAccessPatient} from './domain';
import {physioInput} from './physio';
import {readAssessment} from './assessment';
import type {User,ClinicalNote} from './types';

export async function savePhysioRecord(user:User,payload:unknown) {
  authorize(user.role==='practitioner'&&user.specialty==='physiotherapist');
  const d=physioInput.parse(payload);
  return transaction(async()=>{
    const assessment=await one<ClinicalNote>('SELECT * FROM notes WHERE id=?',d.assessmentId);
    authorize(assessment && await canAccessPatient(user,assessment.patient_id),'Choose an evaluation for a patient in your care.');
    authorize(await one("SELECT id FROM users WHERE id=? AND role='patient' AND active=1", assessment.patient_id), "Patient is inactive or unavailable.");
    authorize(readAssessment(assessment.assessment_json),'A standard or chiropractic evaluation is required first.');
    authorize(!d.published||assessment.published,'Release the evaluation before sharing its rehabilitation records.');
    const recordId=id('PHY');
    await run('INSERT INTO physio_records(id,patient_id,practitioner_id,assessment_id,kind,payload,published) VALUES (?,?,?,?,?,?,?)',recordId,assessment.patient_id,user.id,assessment.id,d.kind,JSON.stringify(d),Number(d.published));
    await audit(user.id,`physio.${d.kind}_created`,recordId);
    if(d.published)await notify(assessment.patient_id,'Your physiotherapy care has been updated','A new care plan, progress record or discharge summary is available in your physiotherapy journey.');
    if(d.reviewDate)await notify(user.id,'You planned a follow-up review',`You scheduled a review for ${d.reviewDate}. Book an available appointment to confirm the next visit.`);
    return recordId;
  });
}

export async function withdrawPhysioRecord(user: User, recordId: string) {
  authorize(clinicalMode && user.role === 'practitioner' && user.specialty === 'physiotherapist');
  await transaction(async () => {
    const record = await one<{patient_id:string; practitioner_id:string}>(
      'SELECT patient_id,practitioner_id FROM physio_records WHERE id=? AND published=1 AND withdrawn=0', recordId);
    authorize(record && record.practitioner_id === user.id && await canAccessPatient(user, record.patient_id), 'Record unavailable.');
    await run('UPDATE physio_records SET published=0,withdrawn=1 WHERE id=?', recordId);
    await audit(user.id, 'physio.record_withdrawn', recordId);
  });
}

export async function deletePhysioRecord(user:User,recordId:string) {
  authorize(user.role==='practitioner'&&user.specialty==='physiotherapist');
  return transaction(async()=>{
    const existing=await one<{practitioner_id:string;patient_id:string;payload:string;published:number}>('SELECT * FROM physio_records WHERE id=?',recordId);
    authorize(existing,'Record not found.');
    authorize(existing.practitioner_id===user.id,'You can only delete your own records.');
    authorize(await canAccessPatient(user,existing.patient_id),'Select a patient in your care.');
    if (clinicalMode) authorize(!existing.published && !await one("SELECT id FROM physio_records WHERE id=? AND withdrawn=1", recordId),
      "Released rehabilitation records must be retained.");
    await run('DELETE FROM physio_records WHERE id=?',recordId);
    try {
      const reviewDate=(JSON.parse(existing.payload) as {reviewDate?:string}).reviewDate;
      if(reviewDate)await run("DELETE FROM notifications WHERE user_id=? AND title IN ('You planned a follow-up review','Follow-up planned') AND message LIKE ?",user.id,`%${reviewDate}%`);
    } catch { /* payload not parseable, nothing to clean up */ }
    await audit(user.id,'physio.record_deleted',recordId);
  });
}
