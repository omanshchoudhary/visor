#!/usr/bin/env node
import { createRequire } from "node:module";

import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";

import { addTools } from "./tools.ts";

const { version } = createRequire(import.meta.url)("../package.json") as { version: string };
const url = process.env.VISOR_URL;
const key = process.env.VISOR_READ_KEY;

if (!url || !key) {
    console.error("Set VISOR_URL and VISOR_READ_KEY in your agent's MCP settings.");
    process.exit(1);
}

const visor = { url: url.replace(/\/+$/, ""), key };

serveStdio(() => {
    const server = new McpServer({ name: "visor", version });
    addTools(server, visor);
    return server;
});
