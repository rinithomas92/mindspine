import { z } from "zod";
import { audit, closeDatabase, id, one, run, transaction } from "../src/lib/db";
import { clinicalMode } from "../src/lib/clinical-access";
import { hashPassword } from "../src/lib/password";

const name = z.string().trim().min(1).max(200).parse(process.env.CLINIC_BOOTSTRAP_NAME);
const email = z.email().max(200).parse(process.env.CLINIC_BOOTSTRAP_EMAIL?.trim().toLowerCase());
const password = z.string().min(12).max(128).parse(process.env.CLINIC_BOOTSTRAP_PASSWORD);
try {
    if (!clinicalMode || process.env.MINDSPINE_TENANT_ID || email.endsWith("@mindspine.local"))
        throw new Error("Bootstrap requires single-practice clinical mode and a real-format clinic email.");
    await transaction(async () => {
        if (await one("SELECT id FROM users LIMIT 1")) throw new Error("Bootstrap requires an empty account database.");
        const userId = id("USR");
        await run("INSERT INTO users(id,name,email,password,role) VALUES (?,?,?,?,?)", userId, name, email, hashPassword(password), "admin");
        await audit(userId, "account.admin_bootstrapped", userId);
    });
    console.log("Initial clinic administrator created.");
} finally {
    await closeDatabase();
}
