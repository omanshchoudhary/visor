import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { addTools } from "./tools.ts";

const visor = { url: "https://visor.test", key: "read-key" };
const numbers = { requests: 50, errorRate: 0.1, p50: 10, p95: 20, p99: 30 };

function visorAnswers(body: unknown, status = 200) {
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
        Promise.resolve(
            new Response(typeof body === "string" ? body : JSON.stringify(body), { status }),
        ),
    );
    vi.stubGlobal("fetch", fetch);
    return fetch;
}

async function connect(): Promise<Client> {
    const handler = createMcpHandler(() => {
        const server = new McpServer({ name: "visor", version: "0.0.0" });
        addTools(server, visor);
        return server;
    });
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(
        new StreamableHTTPClientTransport(new URL("http://mcp.test/mcp"), {
            fetch: (url, init) => handler.fetch(new Request(url, init)),
        }),
    );
    return client;
}

async function call(name: string, input: Record<string, unknown> = {}) {
    const client = await connect();
    const result = await client.callTool({ name, arguments: input });
    const [block] = result.content;
    const text = block?.type === "text" ? block.text : "";

    return { failed: result.isError === true, text };
}

async function read(name: string, input: Record<string, unknown> = {}): Promise<unknown> {
    const { failed, text } = await call(name, input);
    expect(failed).toBe(false);
    return JSON.parse(text);
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("talking to visor", () => {
    it("asks with the read key and never puts it in the address", async () => {
        const fetch = visorAnswers({ ...numbers, previous: numbers });
        await read("project_health", { range: "7d" });

        const [url, init] = fetch.mock.calls[0] ?? [];
        expect(url).toBe("https://visor.test/api/read/overview?range=7d");
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer read-key");
    });

    it("says what to do when visor can't answer", async () => {
        visorAnswers({ error: "Invalid api key" }, 401);
        expect(await call("project_health")).toEqual({
            failed: true,
            text: "Visor rejected the read key. It may be wrong or revoked.",
        });

        visorAnswers({ error: "Too many requests" }, 429);
        expect((await call("project_health")).text).toBe("Visor answered 429: Too many requests");

        visorAnswers("<!doctype html>");
        expect((await call("project_health")).text).toContain("Check that VISOR_URL is your Visor");

        vi.stubGlobal("fetch", () => Promise.reject(new TypeError("fetch failed")));
        expect((await call("project_health")).text).toContain(
            "Can't reach Visor at https://visor.test",
        );
    });

    it("only offers tools that read", async () => {
        const { tools } = await (await connect()).listTools();

        expect(tools.length).toBeGreaterThan(0);
        for (const tool of tools) {
            expect(tool.annotations?.readOnlyHint).toBe(true);
            expect(tool.description).toBeTruthy();
        }
    });
});

describe("project_health", () => {
    it("looks at the last 24 hours unless asked otherwise", async () => {
        const fetch = visorAnswers({ ...numbers, previous: numbers });

        expect(await read("project_health")).toEqual({ ...numbers, previous: numbers });
        expect(fetch.mock.calls[0]?.[0]).toContain("range=24h");
    });

    it("refuses a range visor doesn't have", async () => {
        const fetch = visorAnswers({});

        expect((await call("project_health", { range: "5d" })).failed).toBe(true);
        expect(fetch).not.toHaveBeenCalled();
    });
});
