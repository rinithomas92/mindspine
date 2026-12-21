export const tenantIdPattern = /^[a-z0-9][a-z0-9-]{0,62}$/;

// The legacy user id remains the principal/chart id during the compatibility phase.
export const tenantTables = [
    "users", "sessions", "slots", "unavailable_slots", "appointments", "notes",
    "invoices", "notifications", "files", "audit", "settings", "rate_limits",
    "care_links", "service_catalogs", "services", "physio_records",
] as const;

export const tenantReferences = [
    ["sessions", "user_id", "users", "id"],
    ["slots", "practitioner_id", "users", "id"],
    ["unavailable_slots", "practitioner_id", "users", "id"],
    ["appointments", "patient_id", "users", "id"],
    ["appointments", "practitioner_id", "users", "id"],
    ["notes", "patient_id", "users", "id"],
    ["notes", "practitioner_id", "users", "id"],
    ["notes", "appointment_id, patient_id", "appointments", "id, patient_id"],
    ["invoices", "appointment_id, patient_id", "appointments", "id, patient_id"],
    ["notifications", "user_id", "users", "id"],
    ["files", "uploaded_by", "users", "id"],
    ["files", "patient_id", "users", "id"],
    ["files", "appointment_id, patient_id", "appointments", "id, patient_id"],
    ["audit", "actor_id", "users", "id"],
    ["care_links", "patient_id", "users", "id"],
    ["care_links", "clinician_id", "users", "id"],
    ["service_catalogs", "practitioner_id", "users", "id"],
    ["services", "practitioner_id", "users", "id"],
    ["physio_records", "patient_id", "users", "id"],
    ["physio_records", "practitioner_id", "users", "id"],
    ["physio_records", "assessment_id, patient_id", "notes", "id, patient_id"],
] as const;

export const tenantPrincipals = ["staff_memberships", "patient_charts", "portal_grants"] as const;

export const tenantPrincipalSchema = `
CREATE TABLE staff_memberships (
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    user_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'practitioner')),
    active INTEGER NOT NULL CHECK (active IN (0, 1)),
    PRIMARY KEY (tenant_id, user_id),
    FOREIGN KEY (tenant_id, user_id) REFERENCES users(tenant_id, id) ON DELETE CASCADE
);
CREATE TABLE patient_charts (
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    id TEXT NOT NULL,
    active INTEGER NOT NULL CHECK (active IN (0, 1)),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, id) REFERENCES users(tenant_id, id) ON DELETE CASCADE
);
CREATE TABLE portal_grants (
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    chart_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    active INTEGER NOT NULL CHECK (active IN (0, 1)),
    PRIMARY KEY (tenant_id, chart_id, user_id),
    FOREIGN KEY (tenant_id, chart_id) REFERENCES patient_charts(tenant_id, id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, user_id) REFERENCES users(tenant_id, id) ON DELETE CASCADE
);
`;

type PrincipalRow = { tenant: string; id: string; role: string; active: string; password: string };

export function projectTenantPrincipal(row: PrincipalRow, conflict: string) {
    return `
      INSERT INTO staff_memberships (tenant_id,user_id,role,active)
      SELECT ${row.tenant},${row.id},${row.role},${row.active}
      WHERE ${row.role} IN ('admin','practitioner')
      ON CONFLICT (tenant_id,user_id) DO UPDATE SET role=excluded.role,active=excluded.active;
      INSERT INTO patient_charts (tenant_id,id,active)
      SELECT ${row.tenant},${row.id},${row.active} WHERE ${row.role}='patient'
      ON CONFLICT (tenant_id,id) DO UPDATE SET active=excluded.active;
      INSERT INTO portal_grants (tenant_id,chart_id,user_id,active)
      SELECT ${row.tenant},${row.id},${row.id},
             CASE WHEN ${row.active}=1 AND ${row.password}<>'!portal-disabled' THEN 1 ELSE 0 END
      WHERE ${row.role}='patient'
      ON CONFLICT (tenant_id,chart_id,user_id) ${conflict};
    `;
}

export const legacyPrincipalBackfill = `
INSERT INTO staff_memberships SELECT tenant_id,id,role,active FROM users WHERE role IN ('admin','practitioner');
INSERT INTO patient_charts SELECT tenant_id,id,active FROM users WHERE role='patient';
INSERT INTO portal_grants SELECT tenant_id,id,id,
    CASE WHEN active=1 AND password<>'!portal-disabled' THEN 1 ELSE 0 END FROM users WHERE role='patient';
`;

export const activeTenantPrincipal = `(
    (u.role='patient' AND EXISTS (
        SELECT 1 FROM patient_charts c JOIN portal_grants g ON g.tenant_id=c.tenant_id AND g.chart_id=c.id
        WHERE c.tenant_id=u.tenant_id AND c.id=u.id AND c.active=1 AND g.user_id=u.id AND g.active=1
    )) OR (u.role IN ('admin','practitioner') AND EXISTS (
        SELECT 1 FROM staff_memberships m
        WHERE m.tenant_id=u.tenant_id AND m.user_id=u.id AND m.role=u.role AND m.active=1
    ))
)`;
