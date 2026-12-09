import {initializeDatabase,closeDatabase} from '../src/lib/db';
import {verifyDatabaseSchema} from '../src/lib/schema-check';
try {
  await initializeDatabase();
  await verifyDatabaseSchema();
  console.log('Database schema migrated and verified successfully.');
} finally {
  await closeDatabase();
}
