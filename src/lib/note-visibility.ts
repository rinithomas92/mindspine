import { readAssessment } from './assessment';
import type { ClinicalNote } from './types';

// Apply before serialization or report generation; missing consent stays private.
export function patientNote<T extends ClinicalNote>(note: T): T {
  const assessment = readAssessment(note.assessment_json);
  return { ...note, assessment_json: assessment ? JSON.stringify({
    ...assessment, progress: assessment.progress.filter(entry => entry.visibleToPatient === true),
  }) : '' };
}
