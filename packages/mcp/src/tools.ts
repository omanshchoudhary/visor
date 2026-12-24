import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { askVisor, type Visor } from "./visor.ts";

const rangeInput = z
    .enum(["1h", "24h", "7d", "30d"])
    .default("24h")
    .describe("How far back to look");

const summary = z.object({
    requests: z.number(),
    errorRate: z.number(),
    p50: z.number(),
    p95: z.number(),
    p99: z.number(),
});

const overviewAnswer = summary.extend({ previous: summary });

function answer(value: unknown) {
    return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

export function addTools(server: McpServer, visor: Visor): void {
    server.registerTool(
        "project_health",
        {
            description:
                "Shows how the API is doing in production: requests, error rate and response times. " +
                "Start here when asked if something is wrong or if a fix worked. " +
                "errorRate is the share of requests that answered 5xx, from 0 to 1. " +
                "p50, p95 and p99 are response times in milliseconds. " +
                "previous is the same length of time right before, to compare with.",
            inputSchema: z.object({ range: rangeInput }),
            annotations: { readOnlyHint: true },
        },
        async ({ range }) => {
            return answer(await askVisor(visor, `/overview?range=${range}`, overviewAnswer));
        },
    );
}
