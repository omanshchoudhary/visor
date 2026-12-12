# Visor

Open-source, self-hostable API monitoring for Node and Express, with an MCP server so your coding agent can find, fix and verify production errors.

> **Early development.** Nothing is published to npm yet and there is no hosted instance.

## Architecture

```
your express app ──▶ visor sdk ──▶ batch ──▶ ingest api ──▶ postgres
                                   (ingest key)                 │
                                                                ▼
                                                        rollups and issues
                                                                │
                              dashboard ◀── query api ──────────┤
                              (session)           ▲             │
                                                  └── mcp ──────┘
                                                   (read key)
```

The SDK runs inside your app and records how each request finished. Batches reach the ingest API with a write-only key. Postgres is the whole storage layer. The same data is read back by a dashboard over a login session, and by an MCP server over a read-only key.

## Using the SDK

```ts
import express from "express";
import { visor } from "@visorhq/node";

const app = express();

app.use(
    visor({
        url: process.env.VISOR_URL,
        key: process.env.VISOR_KEY,
    }),
);
```

Mount it before your routes. It records the route template (`/users/:id`, never `/users/42`), method, status, duration and timestamp of every request. It never reads headers, bodies, cookies or query values, never blocks a request, and never throws into your app.

| Option            | Default  | Does                                       |
| ----------------- | -------- | ------------------------------------------ |
| `key`             | Required | Ingest key for the project                 |
| `url`             | Required | Base URL of your Visor server              |
| `batchSize`       | `50`     | Events sent in each batch                  |
| `capacity`        | `1000`   | Maximum events held in memory              |
| `flushIntervalMs` | `5000`   | How often a batch is sent                  |
| `maxRetries`      | `3`      | Retries after a failed send                |
| `onError`         | Optional | Called once when an outage begins          |
| `flushOnExit`     | `true`   | Flushes queued events on SIGTERM or SIGINT |

## Why Visor

|                       | Logs and grep             | Hosted APM suite               | Visor                          |
| --------------------- | ------------------------- | ------------------------------ | ------------------------------ |
| Setup                 | Already there             | Agent, config, onboarding call | One middleware line            |
| When something breaks | A line, if you logged it  | Traces and dashboards          | The route, the stack, the alert |
| Who owns the data     | You                       | The vendor                     | You                            |
| Your coding agent     | Pastes from your terminal | Sometimes, through a plugin    | Read-only MCP, scoped to a key |
| Cost                  | Your time                 | Per host or per seat           | Free, open source              |

## Running it locally

Requires Node 26 (see `.nvmrc`), pnpm 12 and Docker.

```bash
pnpm install
cp apps/server/.env.example apps/server/.env   # then fill in the values
docker compose up                              # whole stack, built images
```

For day-to-day development, run the databases in Docker and the apps on your machine:

```bash
docker compose up -d postgres mailpit
pnpm --filter @visorhq/server db:migrate
pnpm dev
```

The server listens on `http://localhost:3000`, the full stack serves on `http://localhost:8080`, and Mailpit's inbox is on `http://localhost:8025`.

## Ingest performance

1,000 events/s for 5 minutes, server and Postgres on the same machine:

| | |
| --- | --- |
| Events written | 300,000 of 300,000 sent |
| Throughput | 999 events/s |
| Batch latency | p50 42 ms, p90 90 ms, p99 125 ms |
| Errors | 0 |

Batches of 50 over 10 connections, measured with autocannon. Reproduce it against a running server:

```bash
pnpm --filter @visorhq/server loadtest --duration 300 --rate 1000 --batch 50
```

Ingest is rate limited per key, 500 events/s by default, so raise `INGEST_EVENTS_PER_SECOND` on the server before asking for more than that.

There is no daily event limit unless you set one. `INGEST_DAILY_EVENT_LIMIT` caps how many events each organization can send per UTC day; once it's reached, ingest answers 429 with `Retry-After` until midnight and the SDK pauses until then.

Old data is deleted every hour in small batches: raw events and minute rollups after 7 days, hour rollups after 90 days and day rollups after 365 days. Change them with `RETENTION_EVENTS_DAYS`, `RETENTION_MINUTES_DAYS`, `RETENTION_HOURS_DAYS` and `RETENTION_DAYS_DAYS`.

Latency is stored as a histogram of 17 bands that double in width, so p50, p95 and p99 stay correct over any range: merging minutes into hours and days is exact, never an average of percentiles. A reported percentile is the upper edge of its band, so it is never below the true value and always less than twice it (anything under 1 ms reports 1 ms, and anything over 32.8 s reports 32.8 s while the max keeps the real value). Tests check this against percentiles computed from raw events.

## Repository layout

| Path | What it is |
| --- | --- |
| `apps/server` | Express API, Prisma schema and migrations |
| `apps/web` | The dashboard |
| `apps/site` | The landing page |
| `packages/sdk` | `@visorhq/node`, the SDK that runs inside your app |
| `packages/contract` | The versioned event shape shared by SDK and server |
| `packages/mcp` | The MCP server |
| `packages/ui` | Shared design system |

## Contributing

Visor is open source but doesn't accept pull requests. Bug reports and ideas are welcome as issues. Security issues go through [SECURITY.md](SECURITY.md), not public issues.

## Support

The hosted demo runs on free plans. If Visor saves you time, you can [buy me a coffee](https://buymeacoffee.com/omanshchoudhary) to help keep it running.

## Licence

The server, dashboard and landing page are [AGPL-3.0](LICENSE). The packages that run inside your app or your agent, `@visorhq/node` and `@visorhq/mcp`, are [MIT](packages/sdk/LICENSE), so adding them never puts license obligations on your code.
