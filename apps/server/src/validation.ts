import { z } from "zod";

const MAX_NAME_LENGTH = 100;
const MAX_EMAIL_LENGTH = 254;

export const nameSchema = z
    .string()
    .trim()
    .min(1)
    .max(MAX_NAME_LENGTH)
    .refine((value) => !value.includes("\0"));

export const emailSchema = z.email().max(MAX_EMAIL_LENGTH);

// postgres can't store a null byte or half a surrogate pair, and one would fail the whole batch
export function storableText(value: string, maxLength: number): string {
    return Buffer.from(value.slice(0, maxLength).replaceAll("\0", "\uFFFD")).toString();
}
