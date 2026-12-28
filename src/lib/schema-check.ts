import { all } from './db';

// Columns required by authentication, workspaces, actions and downloads.
// Check metadata only; this never reads patient records or changes the database.
const requiredColumns: Record<string, string[]> = Object.fromEntries(Object.entries({
  users: 'id name email password role active phone date_of_birth gender referral_source history avatar practitioner_logo specialty created_at',
  sessions: 'token user_id expires_at',
  slots: 'id practitioner_id starts_at duration_minutes',
  unavailable_slots: 'id practitioner_id starts_at duration_minutes',
  appointments: 'id patient_id practitioner_id starts_at duration_minutes service status reason amount created_at updated_at',
  notes: 'id patient_id practitioner_id appointment_id diagnosis notes plan published created_at assessment_json',
  invoices: 'id patient_id appointment_id amount status payment_reference presentation_snapshot created_at',
  notifications: 'id user_id title message is_read created_at',
  files: 'id patient_id uploaded_by name mime size content appointment_id document_type description created_at',
  audit: 'id actor_id action entity created_at',
  settings: 'key value',
  rate_limits: 'key attempts window',
  care_links: 'patient_id clinician_id',
  physio_records: 'id patient_id practitioner_id assessment_id kind payload published created_at',
  services: 'id practitioner_id name amount active',
  service_catalogs: 'practitioner_id',
}).map(([table, columns]) => [table, columns.split(' ')]));

if (process.env.MINDSPINE_CLINICAL_MODE === "true") {
  requiredColumns.files.push('published');
  requiredColumns.physio_records.push('withdrawn');
  requiredColumns.invoices.push('payment_date', 'refund_date', 'refund_reference');
  requiredColumns.clinical_revisions = ['id', 'record_id', 'actor_id', 'snapshot', 'created_at'];
}

export async function verifyDatabaseSchema() {
  const postgres = !!process.env.DATABASE_URL;
  const columns = postgres
    ? await all<{ table_name: string; column_name: string }>(
      'SELECT table_name,column_name FROM information_schema.columns WHERE table_schema=current_schema()')
    : (await Promise.all(Object.keys(requiredColumns).map(async table =>
      (await all<{ name: string }>('SELECT name FROM pragma_table_info(?)', table))
        .map(column => ({ table_name: table, column_name: column.name })),
    ))).flat();
  const present = new Set(columns.map(column => `${column.table_name}.${column.column_name}`));
  const missing = Object.entries(requiredColumns).flatMap(([table, names]) =>
    names.filter(name => !present.has(`${table}.${name}`)).map(name => `${table}.${name}`));
  if (postgres && !present.has('audit.sequence')) missing.push('audit.sequence');
  const indexes = postgres
    ? await all<{name:string}>("SELECT indexname name FROM pg_indexes WHERE schemaname=current_schema()")
    : await all<{name:string}>("SELECT name FROM sqlite_master WHERE type='index'");
  const indexNames = new Set(indexes.map(index=>index.name));
  for (const name of ['occupied_slot','patient_slot','service_names','patient_phone_identity','email_identity'])
    if (!indexNames.has(name)) missing.push('index.'+name);
  if (missing.length) {
    throw new Error(`Database schema is out of date. Missing: ${missing.join(', ')}. Run db:migrate against this environment before deploying.`);
  }
  return { tables: Object.keys(requiredColumns).length };
}
