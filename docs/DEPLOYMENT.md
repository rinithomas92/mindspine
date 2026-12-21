# Vercel Hobby deployment

- Site: https://mindspine.vercel.app
- Vercel project: `rinithomas92s-projects/mindspine`, Hobby plan.
- Database: `mindspine-db`, Neon `free_v3`, Singapore.
- Node.js: 24.x. Vercel Functions: `sin1`, matching the database region.
- Production environment: `DATABASE_URL` supplied by the Neon integration; `DEMO_MODE=true` for fictional accounts.
- Session cookies remain secure on HTTPS. Do not set `COOKIE_SECURE=false` on Vercel.

## Updating the linked project

Run `npm ci`, `npm test`, `npm run typecheck`, and `npm run build`, then `vercel deploy --prod`. The `.vercel` link is local and ignored by Git. On another machine, run `vercel link` and select the existing MindSpine project.

Before deploying to an existing database, load that environment's connection and run `node --env-file=.env.vercel --import tsx scripts/db-check.ts`. This read-only check reports missing application columns, including authentication and document fields, before users encounter a workspace error. If it fails, review and run the migration, then repeat the check. `db:migrate` also verifies the resulting schema and closes the database connection even when verification fails.

Schema initialization is explicit, not performed in every request. Pull environment variables into an ignored file with `vercel env pull .env.vercel --environment production`, then run `node --env-file=.env.vercel --import tsx scripts/db-migrate.ts`. The initializer adds missing tables/indexes; future changes to existing columns require deliberate migrations.

Seed only a new fictional demo database with a locally supplied `SEED_PASSWORD`. The seed refuses to overwrite existing users. Do not copy real patient data into this public demo. Environment files, local databases, and QA artifacts are excluded from deployment by `.vercelignore`.

## Verification

`scripts/cloud-smoke.mjs` exercises the live fictional demo using Playwright and verifies PostgreSQL persistence. Supply `TEST_URL` and `DATABASE_URL` explicitly; never point this demo-account test at real clinical data. It removes its test booking and invoice, retaining audit/notification events. Microsoft Edge is the configured local browser.

Online payments and external messaging remain unconnected. This deployment is an evaluation environment, not evidence of full clinical production readiness. Vercel Hobby is intended for personal, non-commercial projects; review Vercel's current plan terms before commercial use.

## Tenant foundation and controlled migration

The application still exposes the existing clinic workspace. A tenant-bound deployment selects one clinic using the server-only `MINDSPINE_TENANT_ID` setting. There is no tenant registration, switcher, or cross-clinic identity linking. Preserve the existing demo deployment separately. Use `db:migrate` for the legacy schema before rehearsing the tenant migration. Deploy builds no longer run migrations.

Use a restored database copy to review ownership. The migration accepts an approved JSON manifest with:

- `tenantId`, the clinic identifier in lowercase letters, digits, and hyphens.
- `confirmSinglePractice: true`, an explicit assertion that the source belongs to one clinic.
- `principals`, one `{ "id": "...", "role": "..." }` entry for every existing user.
- `rowCounts`, the reviewed count of every legacy table listed in `src/lib/tenant-schema.ts`.

Pause writes and compare the approved inventory before execution. The migration locks the source tables, rejects differing inventories and invalid relationships, retains existing IDs and records, and adds no care links. A mixed-practice database requires a separately reviewed ownership map before migration. A matching inventory cannot establish who owns the underlying records.

The deliberate entry point is `node --import tsx scripts/db-migrate-tenancy.ts --apply <approved-manifest.json> <postgres|sqlite>`. Supply `TENANT_MIGRATION_DATABASE_URL` or `TENANT_MIGRATION_DATABASE_PATH` explicitly, using the reviewed target. PostgreSQL requires the application tables in `public` and a migration role authorized to install the policies and provision the `mindspine_runtime` role. Connect the app as a separate login with membership in that role. The app rejects an owner, privileged role, missing tenant configuration, or a database without the expected forced RLS. SQLite uses one migrated clinic per file and rejects a mismatched deployment tenant.

Tenant-scoped staff memberships, charts, and portal grants are synchronized from legacy account state during this compatibility phase. This preserves existing portal access and its existing identity-verification limitations. Independent clinic onboarding remains closed pending verified identity linking, invitations and claims, authenticated endpoint coverage, and a rollout rehearsal with the production pooler.

## Single-practice clinical rollout

Keep the demo database and deployment separate. Provision a dedicated PostgreSQL database for the clinic and set `MINDSPINE_CLINICAL_MODE=true` for migrations and application runtime. Leave `MINDSPINE_TENANT_ID` unset. Run the existing migration and schema check deliberately with the clinical configuration and separate migration and runtime credentials. The clinical schema refuses runtime connections when clinical mode is off, and clinical PostgreSQL runtime refuses an unmigrated schema. Keep older artifacts and preview deployments isolated from the clinical database. Existing documents without a release decision start private in clinical mode and require review before release.

Bootstrap the initial administrator only on an empty clinic database. Supply `CLINIC_BOOTSTRAP_NAME`, `CLINIC_BOOTSTRAP_EMAIL`, and a strong unique `CLINIC_BOOTSTRAP_PASSWORD` through the approved secret channel, then run `node --import tsx scripts/bootstrap-clinic-admin.ts`. Remove bootstrap secrets from the environment after use. Configure clinic details, appointment types and fees, and explicit availability before inviting patients.

The administrator creates clinician accounts and issues a single-use code after verifying the recipient. Clinicians can create patient charts, and the administrator verifies patient identity and issues portal access or recovery codes. Give codes directly to the verified recipient using the approved clinic channel. Codes expire after 30 minutes. Issuing one disables the old password and revokes existing sessions. Patients and clinicians set their own passwords through **Use a Clinic Code**. External PDF delivery is disabled. Use the portal for approved releases, and record payments and refunds only after they happen offline.

For loss of the only administrator credential, verify the administrator’s identity through the clinic’s break-glass procedure and record the operator and approval in the incident log. In a private interactive terminal with the reviewed clinic database connection, set `CLINIC_RECOVERY_EMAIL` to the existing active administrator's email and run `node --import tsx scripts/recover-clinic-admin.ts --verified-owner`. The command revokes existing sessions and prints a single-use, 30-minute code. Give it directly to the verified administrator to redeem through **Use a Clinic Code**. Keep the code out of shared logs and remove the recovery database credential from the terminal afterward. The database audit records code issuance and redemption for the affected account.

A clinician can withdraw a released document or rehabilitation record they authored. A document can be released again after review. A withdrawn rehabilitation record is retained and stays withdrawn if its evaluation is republished. Review any copies already downloaded during incident handling. Complete or cancel a visit before recording a full offline refund. A refunded visit cannot be rescheduled. Embedded account images are limited to 1.5 MiB each, and clinical document uploads are limited to 4 MiB.

For rollback, close clinical ingress and retain the latest database snapshot. Use a previously verified clinical-mode-compatible artifact with the same schema or roll forward. Keep the baseline and demo artifacts away from the clinical database. If restoration is needed, reconcile bookings, payments, and document release events before reopening.

Before first real patient intake, verify the clinical database and TLS configuration, staff access controls, edge sign-in throttling, restricted database and support access, backup restoration, monitoring and alerting, document handling and scanning, and the clinic’s privacy and retention procedures. Rehearse the identity-verification, recovery, and first booking workflows on the chosen deployment with fictional accounts.

### Single-practice staging commands

Use a private HTTPS staging hostname and a dedicated PostgreSQL database in the `public` schema with fictional data only. Use Node.js 24.x, a build-only hosting command, and a database URL with certificate verification (`sslmode=verify-full`). Set these runtime variables in the staging host. Local commands below assume a Bash release shell with access to the pinned candidate and its installed dependencies.

| Runtime setting | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `MINDSPINE_CLINICAL_MODE` | `true` |
| `DATABASE_URL` | Secret-managed, restricted staging PostgreSQL URL |
| `MINDSPINE_TENANT_ID`, `DATABASE_PATH`, `COOKIE_SECURE`, `DEMO_MODE`, `SEED_PASSWORD` | Unset |

Inject `STAGING_MIGRATION_DATABASE_URL` and `STAGING_RUNTIME_DATABASE_URL` from the secret store. Use a direct DDL-capable migration connection and a separate restricted login named `mindspine_staging_app`, or substitute the provider’s dedicated role below. The runtime must never receive the migration credential.

```sh
# Use a dedicated release shell, then stop at the first failed command.
set -eu
unset MINDSPINE_TENANT_ID DATABASE_PATH COOKIE_SECURE DEMO_MODE SEED_PASSWORD
export NODE_ENV=production MINDSPINE_CLINICAL_MODE=true

DATABASE_URL="${STAGING_MIGRATION_DATABASE_URL:?}" node --import tsx scripts/db-migrate.ts
```

After migration, apply these grants as the database owner on the dedicated staging database. Provision the login and its secret separately. Keep the login free of ownership, DDL privileges, and privileged role memberships.

```sql
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO mindspine_staging_app;
GRANT SELECT ON public.users, public.sessions, public.slots, public.unavailable_slots,
    public.appointments, public.notes, public.invoices, public.notifications, public.files,
    public.audit, public.settings, public.rate_limits, public.care_links, public.physio_records,
    public.services, public.service_catalogs, public.clinical_revisions TO mindspine_staging_app;
GRANT INSERT ON public.users, public.sessions, public.slots, public.unavailable_slots,
    public.appointments, public.notes, public.invoices, public.notifications, public.files,
    public.audit, public.rate_limits, public.care_links, public.physio_records, public.services,
    public.service_catalogs, public.clinical_revisions, public.settings TO mindspine_staging_app;
GRANT UPDATE ON public.users, public.appointments, public.notes, public.invoices,
    public.notifications, public.files, public.settings, public.rate_limits, public.physio_records,
    public.services TO mindspine_staging_app;
GRANT DELETE ON public.sessions, public.slots, public.unavailable_slots, public.appointments,
    public.notes, public.invoices, public.notifications, public.rate_limits, public.physio_records,
    public.settings
    TO mindspine_staging_app;
GRANT USAGE ON SEQUENCE public.audit_sequence_seq TO mindspine_staging_app;
```

In the same release shell, verify schema visibility under the runtime login and bootstrap the first administrator.

```sh
DATABASE_URL="${STAGING_RUNTIME_DATABASE_URL:?}" node --import tsx scripts/db-check.ts

# Inject these three values from the secret store. Bootstrap only once on an empty database.
: "${CLINIC_BOOTSTRAP_NAME:?}" "${CLINIC_BOOTSTRAP_EMAIL:?}" "${CLINIC_BOOTSTRAP_PASSWORD:?}"
export CLINIC_BOOTSTRAP_NAME CLINIC_BOOTSTRAP_EMAIL CLINIC_BOOTSTRAP_PASSWORD
DATABASE_URL="${STAGING_RUNTIME_DATABASE_URL:?}" node --import tsx scripts/bootstrap-clinic-admin.ts
unset CLINIC_BOOTSTRAP_NAME CLINIC_BOOTSTRAP_EMAIL CLINIC_BOOTSTRAP_PASSWORD
```

Rehearse recovery in a private interactive terminal. Record the verified owner and approving operator in the incident record. Keep the generated code out of shared logs and give it directly to the verified owner for **Use a Clinic Code**. Confirm the old password and session stop working and that the new code is single-use.

```sh
# Inject the current administrator's email and authorized recovery database URL.
: "${CLINIC_RECOVERY_EMAIL:?}"
export CLINIC_RECOVERY_EMAIL
DATABASE_URL="${STAGING_RECOVERY_DATABASE_URL:?}" node --import tsx scripts/recover-clinic-admin.ts --verified-owner
unset CLINIC_RECOVERY_EMAIL STAGING_RECOVERY_DATABASE_URL
```

Before approving the candidate, rehearse Doc’s invite and explicit booking availability, two patients’ clinic-code registration and record isolation, concurrent session revocation, document and rehabilitation withdrawal, filtered exports, upload limits, and offline payment and refund transitions. Verify the mode guard, monitoring, backup restoration, and runtime permissions on the chosen host. The demo smoke scripts use different sign-in behavior and are unsuitable for this rehearsal.

For a rollback drill, close staging ingress and take a fresh snapshot. Configure the libpq services and their credentials outside the repository. The source service must target staging, and the restore service must target a separate empty database. Use the snapshot for rehearsal and comparison. After any clinical writes, prefer a verified clinical-compatible application rollback or roll forward on the current database. Reconcile any writes newer than a restored snapshot before reopening. The baseline and public demo must never connect to a clinical database.

```sh
umask 077
: "${STAGING_BACKUP_FILE:?Set a new path in the approved backup location}"
(
  set -C
  pg_dump --dbname="service=${STAGING_SNAPSHOT_SERVICE:?}" --format=custom > "$STAGING_BACKUP_FILE"
)
pg_restore --dbname="service=${STAGING_RESTORE_SERVICE:?}" \
  --exit-on-error --single-transaction --no-owner --no-acl "$STAGING_BACKUP_FILE"
# Reapply the reviewed runtime grants to the isolated restore before checking it.
DATABASE_URL="${STAGING_RESTORE_RUNTIME_DATABASE_URL:?}" node --import tsx scripts/db-check.ts
```
