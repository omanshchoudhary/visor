# Visor Demo Shop

A small Express 5 shop API that demonstrates the Visor Node SDK. It keeps products and orders in memory and does not use a database.

## Configuration

The app reads these environment variables directly from its process environment:

- `VISOR_URL`: Base URL of the Visor server, such as `http://localhost:3000` for a local Visor server.
- `VISOR_KEY`: Ingest key for a Visor project.
- `PORT`: HTTP port for the demo app. Defaults to `4000`, so it does not clash with the Visor server on `3000`.

Visor instrumentation is enabled when both `VISOR_URL` and `VISOR_KEY` are set. The demo app still runs without them.

## Run

From the repository root, install dependencies, build the SDK and start the app. It is left out of the root `pnpm dev` on purpose, so start it on its own:

```sh
pnpm install
pnpm --filter "@visorhq/node..." build
VISOR_URL=http://localhost:3000 VISOR_KEY=your-project-key pnpm --filter @visorhq/demo-app start
```

Start the traffic generator in another terminal:

```sh
pnpm --filter @visorhq/demo-app traffic
pnpm --filter @visorhq/demo-app traffic --rate 10
```

The traffic generator defaults to five requests per second and runs until Ctrl+C. It targets `http://127.0.0.1:4000`; set `APP_URL` to point it elsewhere.

## Routes

- `GET /products`
- `GET /products/:id`
- `POST /cart`
- `POST /checkout`
- `GET /orders/:id`
- `GET /health`
- `GET /reports/daily`
