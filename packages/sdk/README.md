# @visorhq/node

Request and error monitoring for Node.js and Express. It records how every request finished, groups errors by the bug behind them, and sends both to your [Visor](https://github.com/omanshchoudhary/visor) server.

- Works with Express 4 and 5, from `import` or `require`
- No runtime dependencies
- Sends in the background, so your responses never wait for Visor

> **Early release.** Options may change before 1.0.

## Install

```sh
npm install @visorhq/node
```

Requires Node.js 22 or newer.

You also need a Visor server and an ingest key. Create a project on the [free hosted demo](https://visorhq-app.vercel.app), or [run Visor yourself](https://github.com/omanshchoudhary/visor#running-it-locally), then create an ingest key on the project page. The demo is slow and its data may be wiped, so use it to try Visor, not for production.

## Use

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

For the hosted demo, `VISOR_URL` is `https://visorhq-app.vercel.app`.

- `app.use(v)` goes before your routes.
- `app.use(v.errorHandler())` goes after your routes, and before your own error handler if you have one. It passes every error on unchanged, so your responses stay the same.
- Errors with a 4xx status are skipped.
- On Express 4, an error in an async route only reaches the error handler if you pass it to `next(err)`.

If the URL or key is missing, Visor turns itself off with a warning and your app runs as usual.

## Options

| Option            | Default  | Does                                          |
| ----------------- | -------- | --------------------------------------------- |
| `url`             | Required | Base URL of your Visor server                 |
| `key`             | Required | Ingest key for the project                    |
| `batchSize`       | `50`     | Requests that trigger a send                  |
| `capacity`        | `1000`   | Most requests held in memory, oldest dropped  |
| `flushIntervalMs` | `5000`   | How often waiting data is sent                |
| `maxRetries`      | `3`      | Retries after a failed send                   |
| `onError`         | None     | Called once when sending starts to fail       |
| `flushOnExit`     | `true`   | Sends what is waiting on `SIGTERM` or `SIGINT` |

Call `await v.close()` to send what is waiting and stop, for example at the end of a test. It gives up after 10 seconds.

## Nothing showing up?

Failed sends are silent by default, so they never fill your logs. Pass `onError` to see why:

```ts
const v = visor({
  url: process.env.VISOR_URL,
  key: process.env.VISOR_KEY,
  onError: (error) => console.error("visor:", error.message),
});
```

## What it sends

For each request: the route template (`/users/:id`, not `/users/42`), method, status code, duration and start time. For each error: its type, message and stack, with the route and method.

It never reads headers, bodies, cookies or query values. Emails, card numbers and common formats of tokens, passwords and API keys are masked in your app before an error is sent. Masking is best effort, so an unusual secret can still get through. Keep secrets out of error messages.

A router mounted on a path with a parameter, like `app.use("/users/:id", router)`, hides that parameter's name from Visor. Numbers, UUIDs, emails and long IDs then show as `:param`, but a short value such as a username is sent as it is. Create the router with `express.Router({ mergeParams: true })` to keep the name and hide the value.

## Licence

[MIT](https://github.com/omanshchoudhary/visor/blob/main/packages/sdk/LICENSE)
