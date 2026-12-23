import { setTimeout as sleep } from "node:timers/promises";

import type { Prisma as PrismaTypes } from "../generated/prisma/client.ts";
import { prisma } from "../db.ts";
import { HttpError } from "../errors.ts";
import { Prisma } from "../generated/prisma/client.ts";

const MAX_ATTEMPTS = 10;
const BACKOFF_STEP_MS = 20;

function isWriteConflict(error: unknown): boolean {
    if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code === "P2034";

    // a conflict found at commit comes straight from the pg adapter, without a prisma code
    return (
        error instanceof Error &&
        error.name === "DriverAdapterError" &&
        error.message === "TransactionWriteConflict"
    );
}

// serializable, because a guard that counts rows before writing is otherwise
// safe only against itself; postgres aborts the loser and we run it again
export async function inSerializableTransaction<T>(
    run: (tx: PrismaTypes.TransactionClient) => Promise<T>,
): Promise<T> {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
        try {
            return await prisma.$transaction(run, { isolationLevel: "Serializable" });
        } catch (error) {
            if (!isWriteConflict(error)) {
                throw error;
            }
            await sleep(Math.random() * BACKOFF_STEP_MS * attempt);
        }
    }

    throw new HttpError(503, "Too many changes at once. Try again.", 1);
}
