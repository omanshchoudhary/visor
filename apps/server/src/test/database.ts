import { setTimeout as sleep } from "node:timers/promises";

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

export async function untilWaitingForLock(): Promise<void> {
    for (let attempt = 0; attempt < 200; attempt += 1) {
        const [found] = await prisma.$queryRaw<{ count: number }[]>`
            SELECT count(*)::int AS count FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'
        `;
        if (found !== undefined && found.count > 0) return;
        await sleep(10);
    }

    throw new Error("Nothing waited for a lock");
}
