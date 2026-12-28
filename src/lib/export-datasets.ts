import type { User } from "./types";

const namedReports = {
    patient: "patients",
    clinician: "clinicians",
    appointments: "appointments",
    billing: "billing",
} as const;

export function exportDatasets(user: Pick<User, "role" | "specialty">, report: string, requested: string | null) {
    const allowed = user.role === "admin" ? ["patients", "clinicians", "appointments", "billing", "users"]
        : user.role === "practitioner" ? ["patients", "appointments", "clinical", ...(user.specialty === "physiotherapist" ? ["rehabilitation", "billing"] : [])]
        : [];
    if (report === "custom" && requested === null) return new Set<string>();
    const reportDatasets = report === "all" || report === "custom" ? allowed
        : Object.hasOwn(namedReports, report) ? [namedReports[report as keyof typeof namedReports]] : [];
    const explicit = requested === null ? null : new Set(requested.split(",").map(value => value.trim()));
    return new Set(reportDatasets.filter(dataset => allowed.includes(dataset)
        && (explicit ? explicit.has(dataset) : dataset !== "users")));
}
