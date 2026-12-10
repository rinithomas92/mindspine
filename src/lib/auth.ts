import { cookies } from "next/headers";
import { one, run, tenantMode } from "./db";
import { clinicalMode } from "./clinical-access";
import { persistSession, sessionAccountFilter, sessionDigest, sessionMaxAge } from "./sessions";
import type { User } from "./types";
export async function currentUser(): Promise<User | null> {
    const token = (await cookies()).get("mindspine_session")?.value;
    if (!token)
        return null;
    return (await one<User>("SELECT u.id,u.name,u.email,u.role,u.specialty,u.active,u.phone,u.date_of_birth,u.gender,u.referral_source,u.history,u.avatar,u.practitioner_logo,u.created_at FROM users u JOIN sessions s ON u.id=s.user_id WHERE s.token=? AND s.expires_at>? AND u.active=1" + (tenantMode ? " AND s.tenant_id=u.tenant_id" : "") + sessionAccountFilter, sessionDigest(token), Date.now()) ?? null);
}
export async function requireUser() {
    const user = await currentUser();
    if (!user)
        throw new Error("Please sign in to continue.");
    return user;
}
export async function createSession(userId: string, verifiedPasswordHash: string) {
    const token = await persistSession(userId, verifiedPasswordHash);
    (await cookies()).set("mindspine_session", token, {
        httpOnly: true,
        sameSite: "lax",
        secure: clinicalMode || (process.env.NODE_ENV === "production" && process.env.COOKIE_SECURE !== "false"),
        maxAge: sessionMaxAge,
        path: "/",
    });
}
export async function destroySession() {
    const c = await cookies();
    const token = c.get("mindspine_session")?.value;
    if (token)
        await run("DELETE FROM sessions WHERE token=?", sessionDigest(token));
    c.delete("mindspine_session");
}
