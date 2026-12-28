import { z } from "zod";
import { closeDatabase } from "../src/lib/db";
import { issueAdministratorRecovery } from "../src/lib/clinical-access";

try {
    if (process.argv.slice(2).join(" ") !== "--verified-owner" || !process.stdout.isTTY || !process.env.DATABASE_URL)
        throw new Error("Use --verified-owner in a private interactive terminal with an explicit clinic database connection.");
    const email = z.email().max(200).parse(process.env.CLINIC_RECOVERY_EMAIL?.trim().toLowerCase());
    const code = await issueAdministratorRecovery(email);
    process.stdout.write(`Single-use administrator recovery code (expires in 30 minutes): ${code}\n`);
} finally {
    await closeDatabase();
}
