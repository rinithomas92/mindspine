import { createHash, randomBytes } from "node:crypto";
import { clinicalMode, demoAccountPredicate } from "./clinical-access";
import { run, tenantMode, transaction } from "./db";
import { activeTenantPrincipal } from "./tenant-schema";

export const sessionMaxAge = 8 * 60 * 60;
export const sessionDigest = (token: string) => createHash("sha256").update(token).digest("hex");
export const sessionAccountFilter = (tenantMode ? ` AND ${activeTenantPrincipal}` : "")
    + (clinicalMode ? ` AND u.password NOT LIKE '!%' AND NOT ${demoAccountPredicate("u.")}` : "");

export async function persistSession(userId: string, verifiedPasswordHash: string) {
    const token = randomBytes(32).toString("hex");
    return transaction(async () => {
        // Write the credential row so a concurrent revocation must use a fresh PostgreSQL snapshot.
        const current = await run(`UPDATE users AS u SET password=u.password WHERE u.id=? AND u.password=? AND u.active=1${sessionAccountFilter}`,
            userId, verifiedPasswordHash);
        if (!current.changes) throw new Error("Account credentials changed. Sign in again.");
        const now = Date.now();
        await run("DELETE FROM sessions WHERE user_id=? AND expires_at<?", userId, now);
        await run("INSERT INTO sessions(token,user_id,expires_at) VALUES (?,?,?)", sessionDigest(token), userId, now + sessionMaxAge * 1000);
        return token;
    });
}
