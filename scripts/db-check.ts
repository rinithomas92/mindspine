import { closeDatabase } from '../src/lib/db';
import { verifyDatabaseSchema } from '../src/lib/schema-check';

try {
  const result = await verifyDatabaseSchema();
  console.log(`Database schema verified: ${result.tables} tables match the application requirements.`);
} finally {
  await closeDatabase();
}
