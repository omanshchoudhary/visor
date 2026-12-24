import { prisma } from "../db.ts";
import {
    accountLoginRateLimiter,
    deployRateLimiter,
    inviteRateLimiter,
    loginRateLimiter,
    readRateLimiter,
    signUpRateLimiter,
    testAlertRateLimiter,
} from "../services/rate-limit.ts";

export async function resetDatabase(): Promise<void> {
    for (const limiter of [
        accountLoginRateLimiter,
        deployRateLimiter,
        inviteRateLimiter,
        loginRateLimiter,
        readRateLimiter,
        signUpRateLimiter,
        testAlertRateLimiter,
    ]) {
        limiter.reset();
    }

    const tables = await prisma.$queryRaw<{ tablename: string }[]>`
        SELECT tablename FROM pg_tables
        WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
    `;
    if (tables.length === 0) {
        return;
    }
    const list = tables.map((table) => `"${table.tablename}"`).join(", ");
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}
