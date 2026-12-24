import { z } from "zod";

// links are built on it, so nothing may follow the address
const address = z
    .string()
    .trim()
    .refine(
        (value) => /^https?:\/\/[^/?#]+\/*$/.test(value) && URL.canParse(value),
        "Use only the address, like https://visor.example.com",
    )
    .transform((value) => new URL(value).origin);

const schema = z.object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
    DATABASE_URL: z.url(),
    AUTH_SECRET: z.string().min(32),
    APP_URL: address.default("http://localhost:5173"),
    SIGN_UPS: z.enum(["open", "invite"]).default("open"),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
    PROXY_SECRET: z.string().min(32).optional(),
    INGEST_EVENTS_PER_SECOND: z.coerce.number().int().positive().default(500),
    INGEST_BURST: z.coerce.number().int().positive().default(2000),
    INGEST_DAILY_EVENT_LIMIT: z.coerce.number().int().positive().optional(),
    ROLLUP_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
    ROLLUP_LAG_MINUTES: z.coerce.number().int().positive().default(3),
    ROLLUP_HOUR_INTERVAL_MS: z.coerce.number().int().positive().default(300_000),
    ROLLUP_LAG_HOURS: z.coerce.number().int().positive().default(2),
    ROLLUP_DAY_INTERVAL_MS: z.coerce.number().int().positive().default(3_600_000),
    ROLLUP_LAG_DAYS: z.coerce.number().int().positive().default(2),
    RETENTION_INTERVAL_MS: z.coerce.number().int().positive().default(3_600_000),
    RETENTION_EVENTS_DAYS: z.coerce.number().int().positive().default(7),
    RETENTION_MINUTES_DAYS: z.coerce.number().int().positive().default(7),
    RETENTION_HOURS_DAYS: z.coerce.number().int().positive().default(90),
    RETENTION_DAYS_DAYS: z.coerce.number().int().positive().default(365),
    SMTP_HOST: z.string().min(1).optional(),
    SMTP_PORT: z.coerce.number().int().min(1).max(65_535).default(1025),
    SMTP_USER: z.string().min(1).optional(),
    SMTP_PASS: z.string().min(1).optional(),
    MAIL_FROM: z.string().min(1).default("Visor <no-reply@visor.localhost>"),
});

// an empty line in .env means not set
const env = Object.fromEntries(Object.entries(process.env).filter(([, value]) => value !== ""));
const parsed = schema.safeParse(env);

if (!parsed.success) {
    console.error("Invalid environment variables:");
    console.error(z.prettifyError(parsed.error));
    process.exit(1);
}

export const config = parsed.data;

// in development mail goes to mailpit on localhost
export const canSendMail = config.SMTP_HOST !== undefined || config.NODE_ENV !== "production";
