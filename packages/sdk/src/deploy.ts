import http from "node:http";
import https from "node:https";

import { retryAfterMs, sleep } from "./transport.ts";

export type DeployReportOptions = {
    url: string; // base url of the visor server
    key: string; // ingest key
    version: string;
    maxRetries?: number; // default 3
    startDelayMs?: number; // default 1000, a script that ends sooner reports nothing
    timeoutMs?: number; // default 10000, counted once connected
    baseDelayMs?: number; // default 5000, first backoff step
};

type Answer = { status: number; retryAfter: string | null };

const COMMIT_VARIABLES = ["RENDER_GIT_COMMIT", "RAILWAY_GIT_COMMIT_SHA", "HEROKU_BUILD_COMMIT"];
const MAX_VERSION_LENGTH = 100; // the visor server rejects longer ones
const CONNECT_TIMEOUT_MS = 3000; // short, because an unfinished connect keeps the process alive
// past this, the deploy would show up at the wrong time
const MAX_RETRY_AFTER_WAIT_MS = 60_000;

// postgres can't store a null byte or half an emoji
function cleanVersion(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const version = value.replaceAll("\0", "").trim().slice(0, MAX_VERSION_LENGTH);

    return Buffer.from(version).toString() || undefined;
}

export function deployVersion(
    option: string | false | undefined,
    env: NodeJS.ProcessEnv = process.env,
): string | undefined {
    if (option === false) return undefined;

    for (const value of [option, ...COMMIT_VARIABLES.map((name) => env[name])]) {
        const version = cleanVersion(value);
        if (version !== undefined) return version;
    }

    return undefined;
}

function post(
    options: DeployReportOptions,
    timeoutMs: number,
    signal: AbortSignal,
): Promise<Answer> {
    return new Promise((resolve, reject) => {
        const endpoint = new URL(`${options.url.replace(/\/+$/, "")}/api/deploys`);
        const client = endpoint.protocol === "https:" ? https : http;
        const request = client.request(endpoint, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                authorization: `Bearer ${options.key.trim()}`,
            },
            signal,
        });
        const giveUpAfter = (ms: number) => {
            const timer = setTimeout(() => request.destroy(new Error("timed out")), ms);
            timer.unref?.();

            return timer;
        };
        let timer = giveUpAfter(CONNECT_TIMEOUT_MS);

        request.on("socket", (socket) => {
            const onConnected = () => {
                // not possible with fetch, which keeps the process alive until it is answered
                socket.unref();
                clearTimeout(timer);
                timer = giveUpAfter(timeoutMs);
            };
            if (socket.connecting) socket.once("connect", onConnected);
            else onConnected();
        });
        request.on("error", reject);
        request.on("close", () => clearTimeout(timer));
        request.on("response", (response) => {
            response.resume();
            resolve({
                status: response.statusCode ?? 0,
                retryAfter: response.headers["retry-after"] ?? null,
            });
        });
        request.end(JSON.stringify({ version: options.version }));
    });
}

export function reportDeploy(options: DeployReportOptions): () => void {
    const maxRetries = options.maxRetries ?? 3;
    const timeoutMs = options.timeoutMs ?? 10_000;
    const baseDelayMs = options.baseDelayMs ?? 5000;
    const stopping = new AbortController();

    async function report(): Promise<void> {
        await sleep(options.startDelayMs ?? 1000);

        for (let attempt = 0; !stopping.signal.aborted; attempt += 1) {
            const answer = await post(options, timeoutMs, stopping.signal).catch(() => undefined);
            // any other answer is final, like a 404 from a visor server without deploys
            const retryable = answer === undefined || answer.status === 429 || answer.status >= 500;
            if (!retryable || attempt >= maxRetries) return;

            const waitMs =
                retryAfterMs(answer?.retryAfter ?? null) ??
                baseDelayMs * 2 ** attempt * (0.5 + Math.random() * 0.5);
            if (waitMs > MAX_RETRY_AFTER_WAIT_MS) return;
            await sleep(waitMs);
        }
    }

    void report();

    return () => stopping.abort();
}
