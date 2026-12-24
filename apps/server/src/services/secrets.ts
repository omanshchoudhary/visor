import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

import { config } from "../config.ts";

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;

const key = Buffer.from(hkdfSync("sha256", config.AUTH_SECRET, "", "visor stored secrets", 32));

export function encrypt(text: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, key, iv);
    const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);

    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

// undefined when it was encrypted under another AUTH_SECRET, or changed since
export function decrypt(stored: string): string | undefined {
    const bytes = Buffer.from(stored, "base64");

    try {
        const decipher = createDecipheriv(ALGORITHM, key, bytes.subarray(0, IV_BYTES));
        decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));

        return Buffer.concat([
            decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)),
            decipher.final(),
        ]).toString("utf8");
    } catch {
        return undefined;
    }
}
