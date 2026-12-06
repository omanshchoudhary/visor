import express from "express";
import { monitorEventLoopDelay } from "node:perf_hooks";

import type * as Sdk from "../src/index.ts";

const visorUrl = process.env.VISOR_URL;
const app = express();

// the built package, so the bench measures what users install
if (visorUrl) {
    const { visor } = (await import(
        new URL("../dist/index.mjs", import.meta.url).href
    )) as typeof Sdk;
    app.use(visor({ url: visorUrl, key: "visor_ingest_bench" }));
}

app.get("/users/:id", (req, res) => {
    res.json({ id: req.params.id, name: "bench" });
});

const server = app.listen(0, "127.0.0.1", () => {
    const address = server.address();
    process.send?.({ port: typeof address === "object" && address ? address.port : 0 });
});

const loop = monitorEventLoopDelay({ resolution: 1 });

process.on("message", (message) => {
    if (message === "measure") {
        loop.reset();
        loop.enable();
    }
    if (message === "stats") {
        process.send?.({ rss: process.memoryUsage().rss, maxStallMs: loop.max / 1e6 });
    }
});
