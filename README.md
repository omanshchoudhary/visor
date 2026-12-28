# Visor

Open-source, self-hostable API monitoring for Node and Express. It records every request, shows what is slow, groups errors by the bug behind them, and messages you when something breaks.

> **Beta.** The SDK is on npm as [`@visorhq/node`](https://www.npmjs.com/package/@visorhq/node) and the MCP server as [`@visorhq/mcp`](https://www.npmjs.com/package/@visorhq/mcp). There is a [free hosted demo](https://visorhq-app.vercel.app): it is slow, its data may be wiped, and it can't send email, so its alerts only go to Slack.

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

The SDK runs inside your app and records how each request finished. Batches reach the ingest API with a write-only key. Postgres is the whole storage layer. The same data is read back by a dashboard over a login session, and by the MCP server over a read-only key.

## Using the SDK

```ts
import express from "express";
import { visor } from "@visorhq/node";

const app = express();

const v = visor({
    url: process.env.VISOR_URL,
    key: process.env.VISOR_KEY,
});

app.use(v);

// your routes

app.use(v.errorHandler());
```

`app.use(v)` goes before your routes. It records the route template (`/users/:id`, never `/users/42`), method, status, duration and timestamp of every request. It never reads headers, bodies, cookies or query values, never blocks a request, and never throws into your app. If the URL or key is missing, Visor turns itself off with a warning.

A router mounted on a path with a parameter (`app.use("/users/:id", router)`) hides that parameter's name from Visor, which then shows numbers, UUIDs, emails and long IDs as `:param`. Create the router with `express.Router({ mergeParams: true })` to keep the name and to cover short text values such as usernames.

`app.use(v.errorHandler())` goes after your routes, and before your own error handler if you have one. It records the type, message and stack of errors your routes throw or pass to `next(err)`, then hands the same error on, so your responses don't change. Errors with a 4xx status are skipped. On Express 4, an error in an async route only reaches it if you pass it to `next(err)`.

Emails, tokens, passwords, API keys and card numbers are masked in your app before an error is sent, and again on the server before it is stored. Masking is best effort: it covers common formats and names, so an unusual secret can still get through. Keep secrets out of error messages.

| Option            | Default            | Does                                                            |
| ----------------- | ------------------ | --------------------------------------------------------------- |
| `key`             | Required           | Ingest key for the project                                      |
| `url`             | Required           | Base URL of your Visor server                                   |
| `batchSize`       | `50`               | Events sent in each batch                                       |
| `capacity`        | `1000`             | Maximum events held in memory                                   |
| `flushIntervalMs` | `5000`             | How often a batch is sent                                       |
| `maxRetries`      | `3`                | Retries after a failed send                                     |
| `onError`         | Optional           | Called once when an outage begins                               |
| `flushOnExit`     | `true`             | Flushes queued events on SIGTERM or SIGINT                      |
| `version`         | Your host's commit | Version to report as a [deploy](#deploys), `false` turns it off |

## Alerts

Visor checks every project once a minute and sends one message when a problem starts and one when it's over.

| Alert | Sent when | Default |
| --- | --- | --- |
| High error rate | Too many requests answer 5xx | Over 5% in 5 minutes |
| Slow responses | p95 is too high | Over 1 second in 5 minutes |
| New bug | An error Visor hasn't seen before | On |
| Fixed bug came back | A resolved issue happens again | On |

Change the numbers or switch a rule off on the project's Alerts page. The first two need at least 20 requests in that time, and stay quiet for 30 minutes after a problem ends. Bugs found within 10 minutes of a bug alert are sent together in the next one. If the traffic stops, a running alert stays open until there are requests to judge by.

- **Slack:** paste an [incoming webhook](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/) link. It is stored encrypted with a key made from `AUTH_SECRET`, so changing that secret means connecting Slack again.
- **Email:** each member turns it on for themselves. It needs a mail server, set with `SMTP_HOST`.

Links in alerts point to `APP_URL`, so set it to your dashboard's address. A message that can't be delivered is tried again for about half an hour. In rare cases, such as a crash right after sending, one can arrive twice.

## Deploys

Tell Visor when a new version goes live, and it compares the 30 minutes before with the 30 minutes after. The Deploys page flags a deploy that brought more errors or slower responses, the charts mark each deploy, and every issue shows the version it was first seen in.

From `@visorhq/node` 0.1.1 this happens by itself on Render, on Railway when it deploys from GitHub, and on Heroku with [build metadata](https://devcenter.heroku.com/articles/dyno-metadata) turned on. The SDK reads the commit your host sets and reports it when your app starts. On any other host, pass it as the `version` option. To turn this off, set `version: false`.

You can also send it yourself. It takes one request with the project's ingest key. In GitHub Actions, add this step after the one that deploys, with the key saved as a [repository secret](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets):

```yaml
- name: Tell Visor about the deploy
  continue-on-error: true
  env:
    VISOR_INGEST_KEY: ${{ secrets.VISOR_INGEST_KEY }}
  run: |
    curl -sSf --max-time 90 "https://your-visor.example.com/api/deploys" \
      -H "Authorization: Bearer $VISOR_INGEST_KEY" \
      -H "Content-Type: application/json" \
      -d "{\"version\":\"$GITHUB_SHA\",\"url\":\"$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/commit/$GITHUB_SHA\"}"
```

`url` is optional, and sending the same version twice in a row counts once, so the first one to report it wins. The SDK sends no `url`. If you want the link to the commit, use this step and set `version: false`.

A deploy is flagged when the error rate at least doubles, rises by a point or more and at least 5 requests failed, or when p95 grows by half and by 100 ms or more. Both sides need at least 20 requests. It goes by timing alone, so treat a flag as a strong hint, not proof.

## Your coding agent

The MCP server lets a coding agent read a project: what is failing, the stack trace behind it, slow routes, deploys and alerts. It can't change anything. Create a **Read** key on the project page and add this to your agent's MCP settings:

```json
{
  "mcpServers": {
    "visor": {
      "command": "npx",
      "args": ["-y", "@visorhq/mcp"],
      "env": {
        "VISOR_URL": "https://visorhq-app.vercel.app",
        "VISOR_READ_KEY": "your read key"
      }
    }
  }
}
```

Then open your agent in your project and ask "is anything failing in production?". The tools are listed in the [package guide](packages/mcp/README.md).

## Why Visor

|                       | Logs and grep             | Hosted APM suite               | Visor                          |
| --------------------- | ------------------------- | ------------------------------ | ------------------------------ |
| Setup                 | Already there             | Agent, config, onboarding call | Two lines around your routes   |
| When something breaks | A line, if you logged it  | Traces and dashboards          | The route and the stack        |
| Who owns the data     | You                       | The vendor                     | You                            |
| Your coding agent     | Pastes from your terminal | Sometimes, through a plugin    | Read-only MCP                  |
| Cost                  | Your time                 | Per host or per seat           | Free, open source              |

## Self-hosting

One command starts Postgres, the server and the dashboard on your own machine, with HTTPS. The [self-hosting guide](docs/self-hosting.md) goes from an empty server to the first event, and covers settings, backups and updates.

## Running it locally

Requires Node 26 (see `.nvmrc`), pnpm 12 and Docker.

```bash
pnpm install
cp apps/server/.env.example apps/server/.env   # then fill in the values
docker compose up                              # whole stack, built images
```

For day-to-day development, run the databases in Docker and the apps on your machine:

```bash
pnpm --filter "./packages/*" build             # the apps import what this builds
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

Logins are limited to 10 tries per account from one address, then one a minute, and to 100 tries per account from all addresses together, then 10 a minute. Set `SIGN_UPS=invite` to let only the first account and invited people sign up. Sign-ups are limited to 50 at once across the server, then 6 a minute, and invites to 20 per user, then 20 an hour.

If the server runs behind proxies, set `TRUST_PROXY_HOPS` to the number of proxies every request passes through, so the login limit can tell visitors apart (default 0, `compose.yaml` sets 1 for Caddy). A number that is too high lets visitors fake their address.

If a CDN or host in front of the server can't be counted that way, set `PROXY_SECRET` (32 characters or more) and let it send the same value in the `X-Visor-Proxy-Secret` header. The first address in `X-Forwarded-For` is then trusted, but only on requests with the right secret. The proxy has to replace that header, not add to what the visitor sent. The hosted demo does this in [`apps/web/vercel.json`](apps/web/vercel.json).

There is no daily event limit unless you set one. `INGEST_DAILY_EVENT_LIMIT` caps how many events each organization can send per UTC day; once it's reached, ingest answers 429 with `Retry-After` until midnight and the SDK pauses until then.

Old data is deleted every hour in small batches: raw events, errors and minute rollups after 7 days, hour rollups and past alerts after 90 days, and day rollups after 365 days. Change them with `RETENTION_EVENTS_DAYS`, `RETENTION_MINUTES_DAYS`, `RETENTION_HOURS_DAYS` and `RETENTION_DAYS_DAYS`.

Latency is stored as a histogram of 17 bands that double in width, so p50, p95 and p99 stay correct over any range: merging minutes into hours and days is exact, never an average of percentiles. A reported percentile is an estimate inside its band and never above the slowest request, so between 1 ms and 32.8 s it is always more than half and less than twice the true value. Tests check this against percentiles computed from raw events.

## Repository layout

| Path | What it is |
| --- | --- |
| `apps/server` | Express API, Prisma schema and migrations |
| `apps/web` | The dashboard |
| `apps/site` | The landing page |
| `packages/sdk` | `@visorhq/node`, the SDK that runs inside your app |
| `packages/contract` | The versioned event shape shared by SDK and server |
| `packages/mcp` | The MCP server, `@visorhq/mcp` |
| `packages/ui` | Shared design system |

## Contributing

Visor is open source but doesn't accept pull requests. Bug reports and ideas are welcome as issues. Security issues go through [SECURITY.md](SECURITY.md), not public issues.

## Getting help

- **Questions and ideas:** ask in [Discussions](https://github.com/omanshchoudhary/visor/discussions).
- **Bugs:** open an [issue](https://github.com/omanshchoudhary/visor/issues/new/choose).
- **Security problems:** report them privately, as described in [SECURITY.md](SECURITY.md).

## Sponsor

The hosted demo runs on free plans. If Visor saves you time, you can [buy me a coffee](https://buymeacoffee.com/omanshchoudhary) to help keep it running.

## Licence

The server, dashboard and landing page are [AGPL-3.0](LICENSE). The packages that run inside your app or your agent, `@visorhq/node` and `@visorhq/mcp`, are [MIT](packages/sdk/LICENSE), so adding them never puts license obligations on your code.
