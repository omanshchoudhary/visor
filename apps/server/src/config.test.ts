import { afterEach, describe, expect, it, vi } from "vitest";

async function load(env: Record<string, string>) {
    vi.resetModules();
    for (const [name, value] of Object.entries(env)) {
        vi.stubEnv(name, value);
    }
    return import("./config.ts");
}

describe("config", () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    it("treats an empty value as not set", async () => {
        const { config, canSendMail } = await load({
            NODE_ENV: "production",
            SMTP_HOST: "",
            SMTP_PORT: "",
            INGEST_DAILY_EVENT_LIMIT: "",
        });

        expect(config.SMTP_HOST).toBeUndefined();
        expect(config.SMTP_PORT).toBe(1025);
        expect(config.INGEST_DAILY_EVENT_LIMIT).toBeUndefined();
        expect(canSendMail).toBe(false);
    });

    it.each([
        ["https://visor.example.com", "https://visor.example.com"],
        ["https://visor.example.com/", "https://visor.example.com"],
        ["https://Visor.Example.com//", "https://visor.example.com"],
        ["http://localhost:8080", "http://localhost:8080"],
        ["https://visor.example.com:8443/", "https://visor.example.com:8443"],
    ])("reads the address %s", async (given, expected) => {
        const { config } = await load({ APP_URL: given });

        expect(config.APP_URL).toBe(expected);
    });

    it.each([
        "visor.example.com",
        "https://",
        "https://visor.example.com/app",
        "https://visor.example.com/?a=1",
        "https://https://visor.example.com",
        "ftp://visor.example.com",
    ])("refuses to start with the address %s", async (given) => {
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        vi.spyOn(process, "exit").mockImplementation((code) => {
            throw new Error(`exit ${String(code)}`);
        });

        await expect(load({ APP_URL: given })).rejects.toThrow("exit 1");
        expect(errors.mock.calls.join(" ")).toContain("like https://visor.example.com");
    });
});
