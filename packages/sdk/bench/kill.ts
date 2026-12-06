import { fork } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import { parseArgs } from "node:util";

const { values } = parseArgs({
    options: {
        requests: { type: "string", default: "10000" },
        concurrency: { type: "string", default: "50" },
        rounds: { type: "string", default: "3" },
    },
});

const REQUESTS = Number(values.requests);
const CONCURRENCY = Number(values.concurrency);
const ROUNDS = Number(values.rounds);
const WARMUP = Math.min(1000, REQUESTS);
const SLOW_MS = 3000;
const HOST = new URL("./host.ts", import.meta.url);

type Mode = "healthy" | "slow" | "reject" | "hang" | "down";

type Scenario = { name: string; visor: string; mode?: Mode };

const SCENARIOS: Scenario[] = [
    { name: "no sdk", visor: "baseline" },
    { name: "healthy", visor: "answers 202", mode: "healthy" },
    { name: "slow", visor: `answers after ${SLOW_MS / 1000}s`, mode: "slow" },
    { name: "rejects key", visor: "answers 401", mode: "reject" },
    { name: "hangs", visor: "never answers", mode: "hang" },
    { name: "down", visor: "connection refused", mode: "down" },
];

type Sink = { url: string; events: () => number; close: () => Promise<void> };

type Run = {
    ok: number;
    failed: number;
    rps: number;
    p50: number;
    p95: number;
    p99: number;
    rssMb: number;
    maxStallMs: number;
    exitMs: number;
    delivered: number | undefined;
};

async function listen(server: http.Server): Promise<number> {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");

    return (server.address() as AddressInfo).port;
}

// stands in for the visor server, misbehaving on purpose
async function startSink(mode: Exclude<Mode, "down">): Promise<Sink> {
    let events = 0;
    const server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];

        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
            if (mode === "hang") return;
            if (mode === "reject") {
                res.writeHead(401).end();
                return;
            }

            const batch = JSON.parse(Buffer.concat(chunks).toString()) as { events: unknown[] };
            events += batch.events.length;
            const respond = () => res.writeHead(202).end();

            if (mode === "slow") setTimeout(respond, SLOW_MS);
            else respond();
        });
    });
    const port = await listen(server);

    return {
        url: `http://127.0.0.1:${port}`,
        events: () => events,
        close: async () => {
            server.closeAllConnections();
            server.close();
            await once(server, "close");
        },
    };
}

// a port that was just free, so connecting to it is refused
async function closedPortUrl(): Promise<string> {
    const server = http.createServer();
    const port = await listen(server);
    server.close();
    await once(server, "close");

    return `http://127.0.0.1:${port}`;
}

function get(agent: http.Agent, port: number, path: string): Promise<number> {
    return new Promise((resolve, reject) => {
        const req = http.get({ host: "127.0.0.1", port, path, agent }, (res) => {
            res.resume();
            res.on("end", () => resolve(res.statusCode ?? 0));
        });
        req.on("error", reject);
    });
}

function percentile(sorted: Float64Array, p: number): number {
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
}

async function load(port: number, total: number) {
    const agent = new http.Agent({ keepAlive: true, maxSockets: CONCURRENCY });
    const latencies = new Float64Array(total);
    let next = 0;
    let ok = 0;
    let failed = 0;

    const worker = async () => {
        for (let i = next++; i < total; i = next++) {
            const start = process.hrtime.bigint();
            const status = await get(agent, port, `/users/${i}`).catch(() => 0);
            latencies[i] = Number(process.hrtime.bigint() - start) / 1e6;
            if (status === 200) ok++;
            else failed++;
        }
    };

    const started = process.hrtime.bigint();
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    const seconds = Number(process.hrtime.bigint() - started) / 1e9;
    agent.destroy();
    latencies.sort();

    return {
        ok,
        failed,
        rps: total / seconds,
        p50: percentile(latencies, 0.5),
        p95: percentile(latencies, 0.95),
        p99: percentile(latencies, 0.99),
    };
}

async function run(scenario: Scenario): Promise<Run> {
    const sink =
        scenario.mode && scenario.mode !== "down" ? await startSink(scenario.mode) : undefined;
    const visorUrl = scenario.mode === "down" ? await closedPortUrl() : sink?.url;

    const host = fork(HOST, [], {
        env: { ...process.env, VISOR_URL: visorUrl ?? "" },
        stdio: ["ignore", "inherit", "inherit", "ipc"],
    });
    const [ready] = (await once(host, "message")) as [{ port: number }];

    await load(ready.port, WARMUP);
    host.send("measure");
    const result = await load(ready.port, REQUESTS);

    host.send("stats");
    const [stats] = (await once(host, "message")) as [{ rss: number; maxStallMs: number }];

    // sigterm is how a deploy stops the host, the sdk must not hold it up
    const stopping = performance.now();
    host.kill("SIGTERM");
    await once(host, "exit");
    const exitMs = performance.now() - stopping;

    const delivered = sink?.events();
    await sink?.close();

    return {
        ...result,
        rssMb: stats.rss / 1024 / 1024,
        maxStallMs: stats.maxStallMs,
        exitMs,
        delivered,
    };
}

function median(numbers: number[]): number {
    const sorted = [...numbers].sort((a, b) => a - b);

    return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function table(rows: string[][]): string {
    const widths =
        rows[0]?.map((_, column) => Math.max(...rows.map((row) => row[column]?.length ?? 0))) ?? [];

    return rows
        .map((row) => row.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join("  "))
        .join("\n");
}

const results = new Map<string, Run[]>(SCENARIOS.map((scenario) => [scenario.name, []]));

console.log(
    `${os.cpus()[0]?.model ?? "unknown cpu"}, ${os.cpus().length} cores, node ${process.version}`,
);
console.log(
    `${ROUNDS} rounds x ${REQUESTS} requests at concurrency ${CONCURRENCY}, after ${WARMUP} warmup requests\n`,
);

// rounds interleave the scenarios, so machine noise hits all of them alike
for (let round = 1; round <= ROUNDS; round++) {
    for (const scenario of SCENARIOS) {
        process.stdout.write(`round ${round}/${ROUNDS}: ${scenario.name}...\r`);
        results.get(scenario.name)?.push(await run(scenario));
    }
}
process.stdout.write(" ".repeat(60) + "\r");

const baseline = median(results.get("no sdk")?.map((r) => r.p95) ?? []);
const baselineRps = median(results.get("no sdk")?.map((r) => r.rps) ?? []);
const sent = WARMUP + REQUESTS;
const rows = [
    [
        "visor",
        "behaviour",
        "ok",
        "failed",
        "req/s",
        "p50 ms",
        "p95 ms",
        "p99 ms",
        "p95 vs no sdk",
        "cost us/req",
        "max stall ms",
        "rss mb",
        "exit ms",
        "delivered",
    ],
];

for (const scenario of SCENARIOS) {
    const runs = results.get(scenario.name) ?? [];
    const pick = (key: keyof Omit<Run, "delivered">) => median(runs.map((r) => r[key]));
    const p95 = pick("p95");
    const delivered = runs.map((r) => r.delivered);

    rows.push([
        scenario.name,
        scenario.visor,
        String(runs.reduce((sum, r) => sum + r.ok, 0)),
        String(runs.reduce((sum, r) => sum + r.failed, 0)),
        pick("rps").toFixed(0),
        pick("p50").toFixed(2),
        p95.toFixed(2),
        pick("p99").toFixed(2),
        scenario.mode ? `${p95 - baseline >= 0 ? "+" : ""}${(p95 - baseline).toFixed(2)}` : "",
        scenario.mode ? ((1 / pick("rps") - 1 / baselineRps) * 1e6).toFixed(1) : "",
        pick("maxStallMs").toFixed(1),
        pick("rssMb").toFixed(0),
        pick("exitMs").toFixed(0),
        delivered[0] === undefined ? "" : `${median(delivered as number[])}/${sent}`,
    ]);
}

console.log(table(rows));

const failed = [...results.values()].flat().reduce((sum, r) => sum + r.failed, 0);
if (failed > 0) {
    console.error(`\n${failed} host requests failed`);
    process.exitCode = 1;
}
