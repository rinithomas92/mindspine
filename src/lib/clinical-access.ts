import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { audit, one, run, transaction } from "./db";
import { canonicalPhoneSql } from "./login-identifiers";
import { hashPassword } from "./password";
import { phoneInput } from "./phone";
import type { User } from "./types";

export const clinicalMode = process.env.MINDSPINE_CLINICAL_MODE === "true";
export function demoAccountPredicate(prefix = "") {
    return `(${prefix}id='demo-physiotherapist' OR lower(coalesce(${prefix}email,'')) LIKE '%@mindspine.local')`;
}
export const demoAccountSql = demoAccountPredicate();
export const clinicalDirectoryFilter = clinicalMode ? ` AND password NOT LIKE '!%' AND NOT ${demoAccountSql}` : "";
export const setupInput = z.object({
    email: z.union([z.string().trim().max(200).pipe(z.email()).transform(v => v.toLowerCase()), phoneInput]),
    code: z.string().trim().regex(/^[a-f0-9]{32}$/, "Enter the 32-character clinic code."),
    password: z.string().min(12, "Use at least 12 characters.").max(128),
});
export const codeInput = setupInput.pick({email:true,code:true});
const codeDigest = (code: string) => createHash("sha256").update(code).digest("hex");

export async function issueAccessCode(actor: User, userId: string) {
    if (actor.id === userId) throw new Error("Administrator approval is required.");
    if (clinicalMode) {
        if (actor.role !== "admin") throw new Error("Administrator approval is required.");
    } else {
        const target = await one<{role:string}>("SELECT role FROM users WHERE id=? AND active=1",userId);
        if (target?.role !== "patient" || (actor.role !== "admin" && !(actor.role === "practitioner" && await one("SELECT 1 FROM care_links WHERE patient_id=? AND clinician_id=?",userId,actor.id)))) throw new Error("Patient access is unavailable.");
    }
    return replaceWithAccessCode(actor.id, userId, false);
}

export async function issueAdministratorRecovery(email: string) {
    if (!clinicalMode) throw new Error("Administrator recovery requires clinical mode.");
    const account = await one<{ id: string }>("SELECT id FROM users WHERE lower(trim(email))=? AND role='admin' AND active=1", email);
    if (!account) throw new Error("Active administrator account is unavailable.");
    return replaceWithAccessCode(account.id, account.id, true);
}

async function replaceWithAccessCode(actorId: string, userId: string, recovery: boolean) {
    const code = randomBytes(16).toString("hex");
    const pendingPassword = `!setup:${Date.now() + 30 * 60_000}:${codeDigest(code)}`;
    await transaction(async () => {
        const updated = await run(`UPDATE users SET password=? WHERE id=? AND active=1 AND NOT ${demoAccountSql}${recovery ? " AND role='admin'" : ""}`, pendingPassword, userId);
        if (!updated.changes) throw new Error("Account is unavailable.");
        await run("DELETE FROM sessions WHERE user_id=?", userId);
        await audit(actorId, recovery ? "account.admin_recovery_code_issued" : "account.setup_code_issued", userId);
    });
    return code;
}

export async function redeemAccessCode(input: z.infer<typeof codeInput> & {password?:string}) {
    return transaction(async () => {
        const identifier = input.email.startsWith("+")
            ? `(${canonicalPhoneSql})=? AND role='patient'`
            : "lower(trim(email))=?";
        const target = await one<{ id: string; password: string; role:string; phone:string }>(`SELECT id,password,role,phone FROM users WHERE ${identifier} AND active=1 AND NOT ${demoAccountSql}${clinicalMode ? '' : " AND role='patient'"}`, input.email);
        const match = target?.password.match(/^!setup:(\d+):([a-f0-9]{64})$/);
        if (!target || !match || Number(match[1]) <= Date.now() || !timingSafeEqual(Buffer.from(match[2], "hex"), Buffer.from(codeDigest(input.code), "hex"))) return undefined;
        const passwordHash = clinicalMode ? hashPassword(setupInput.shape.password.parse(input.password)) : `!phonehash:${hashPassword(phoneInput.parse(target.phone))}`;
        const updated = await run("UPDATE users SET password=? WHERE id=? AND active=1 AND password=?", passwordHash, target.id, target.password);
        if (!updated.changes) return undefined;
        await run("DELETE FROM sessions WHERE user_id=?", target.id);
        await audit(target.id, "account.setup_code_redeemed", target.id);
        return { userId: target.id, passwordHash };
    });
}
