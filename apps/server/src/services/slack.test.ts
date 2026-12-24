import { afterEach, describe, expect, it, vi } from "vitest";

import { decrypt, encrypt } from "./secrets.ts";
import { DeliveryError, escapeSlack, isSlackWebhook, postToSlack } from "./slack.ts";

const url = "https://hooks.slack.com/services/T000/B000/abcDEF123";

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("isSlackWebhook", () => {
    it("takes a real link", () => {
        expect(isSlackWebhook(url)).toBe(true);
    });

    it.each([
        "http://hooks.slack.com/services/T000/B000/abc",
        "https://hooks.slack.com.evil.com/services/T000/B000/abc",
        "https://evil.com/hooks.slack.com/services/T000/B000/abc",
        "https://user@hooks.slack.com/services/T000/B000/abc",
        "https://hooks.slack.com:8080/services/T000/B000/abc",
        "https://hooks.slack.com/services/../../x",
        "https://hooks.slack.com/services/T000/B000/abc?x=1",
        "https://hooks.slack.com/services/T000/B000/abc\n",
        "http://localhost:3000/services/T000/B000/abc",
        `${url}${"x".repeat(300)}`,
        "",
    ])("refuses %j", (value) => {
        expect(isSlackWebhook(value)).toBe(false);
    });
});

describe("postToSlack", () => {
    const answer = (status: number) => {
        vi.stubGlobal(
            "fetch",
            vi.fn(() => Promise.resolve(new Response("x", { status }))),
        );
    };
    const failure = () =>
        postToSlack(url, "hi").then(
            () => undefined,
            (error: unknown) => error as DeliveryError,
        );

    it("accepts a 200", async () => {
        answer(200);
        await expect(postToSlack(url, "hi")).resolves.toBeUndefined();
    });

    it.each([400, 403, 404, 410])("won't retry a %i", async (status) => {
        answer(status);
        expect(await failure()).toMatchObject({ permanent: true });
    });

    it.each([429, 500, 503])("retries a %i", async (status) => {
        answer(status);
        expect(await failure()).toMatchObject({ permanent: false });
    });

    it("retries when slack can't be reached, without leaking the link", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(() => Promise.reject(new TypeError("fetch failed"))),
        );
        const error = await failure();

        expect(error).toMatchObject({ permanent: false });
        expect(String(error)).not.toContain("abcDEF123");
    });
});

describe("escapeSlack", () => {
    it("turns a mention into plain text", () => {
        expect(escapeSlack("<!channel> a & b")).toBe("&lt;!channel&gt; a &amp; b");
    });
});

describe("encrypt", () => {
    it("gives the text back, and a different result every time", () => {
        expect(decrypt(encrypt(url))).toBe(url);
        expect(encrypt(url)).not.toBe(encrypt(url));
        expect(Buffer.from(encrypt(url), "base64").toString()).not.toContain("slack");
    });

    it("reads nothing from a value that was changed", () => {
        const bytes = Buffer.from(encrypt(url), "base64");
        bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 1;

        expect(decrypt(bytes.toString("base64"))).toBeUndefined();
        expect(decrypt("")).toBeUndefined();
    });
});
