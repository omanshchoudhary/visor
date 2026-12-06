import { HttpError } from "../errors.ts";
import { Prisma } from "../generated/prisma/client.ts";

export function normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
}

export function isPrismaError(error: unknown, code: string): boolean {
    return error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;
}

export function throwIfConflict(error: unknown, message: string): never {
    if (isPrismaError(error, "P2002")) {
        throw new HttpError(409, message);
    }
    throw error;
}

export function throwIfNotFound(error: unknown, message: string): never {
    if (isPrismaError(error, "P2025")) {
        throw new HttpError(404, message);
    }
    throw error;
}
