# Self-hosting Visor

Everything runs on one machine: Postgres, the server and the dashboard, with HTTPS in front. Your data stays there, apart from the alerts you send to Slack or by email.

You need:

- a Linux server with 2 GB of RAM and 10 GB of free disk
- [Docker](https://docs.docker.com/engine/install/) 25 or newer, with Compose 2.24.4 or newer
- a domain or subdomain, like `visor.example.com`, with an A record (IPv4) that points to the server
- ports 80 and 443 open

When idle, all of it together uses about 200 MB of RAM. The 2 GB are for building the images. A million events take about 250 MB of disk, and raw events are deleted after 7 days unless you change that.

## Start it

```bash
git clone https://github.com/omanshchoudhary/visor
cd visor
cp .env.example .env
```

Fill in three lines in `.env`:

| Setting | Value |
| --- | --- |
| `APP_URL` | Your address, like `https://visor.example.com`. Keep the `https://`, because browsers don't store the login without it |
| `AUTH_SECRET` | The output of `openssl rand -hex 32` |
| `POSTGRES_PASSWORD` | The output of `openssl rand -hex 24`. Letters and digits only, because it becomes part of a URL |

Then start it:

```bash
docker compose up -d
```

The first start builds the images, which takes a few minutes. The database tables are created and the HTTPS certificate is fetched on their own. Afterwards, `docker builder prune -af` frees about 3 GB that only the build needed.

**Open your address and create your account right away.** The first account can sign up freely. After that, only invited people can.

## Connect your app

Create an organization, a project and an ingest key in the dashboard, then add the SDK to your Express app:

```bash
npm install @visorhq/node
```

Set `VISOR_URL` to your address and `VISOR_KEY` to the ingest key, and add [two lines around your routes](../README.md#using-the-sdk). The project page switches to live with the first batch, and the numbers follow about 2 minutes later. For your coding agent, use the same address in the [MCP settings](../README.md#your-coding-agent).

## Settings

All of them go in `.env`. Run `docker compose up -d` after a change. An empty line counts as not set. Put a value with special characters in single quotes, like `SMTP_PASS='pa$$word#1'`.

| Setting | Default | Does |
| --- | --- | --- |
| `APP_URL` | Required | The address of your Visor, used for HTTPS and for links in emails and alerts |
| `AUTH_SECRET` | Required | Signs logins and encrypts saved Slack links. If you change it, connect Slack again |
| `POSTGRES_PASSWORD` | Required | Password of the bundled database. It is set on the first start, so changing it here later is not enough |
| `SIGN_UPS` | `invite` | `invite`: only the first account and invited people can sign up. `open`: anyone can |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | Off, port `587` | Your mail server. Invites, password resets and email alerts need it |
| `MAIL_FROM` | `Visor <no-reply@visor.localhost>` | Sender of those emails. Set it to an address your mail server may send from |
| `DATABASE_URL` | The bundled Postgres | Use your own Postgres instead. The bundled one still starts, but stays empty |
| `INGEST_EVENTS_PER_SECOND`, `INGEST_BURST` | `500`, `2000` | How fast one ingest key can send events |
| `INGEST_DAILY_EVENT_LIMIT` | No limit | Events per organization and UTC day |
| `RETENTION_EVENTS_DAYS`, `RETENTION_MINUTES_DAYS` | `7` | Days to keep raw events and errors, and per-minute numbers |
| `RETENTION_HOURS_DAYS` | `90` | Days to keep per-hour numbers and past alerts |
| `RETENTION_DAYS_DAYS` | `365` | Days to keep per-day numbers |

Slack needs no setting here. Paste a webhook URL on a project's Alerts page.

Without a mail server you can use Visor alone, with Slack alerts. Inviting people and resetting a forgotten password need one.

Everyone with an account can create organizations and invite others to them.

## Back up and restore

Save the whole database to a file:

```bash
docker compose exec -T postgres pg_dump -U visor -Fc visor > visor.backup
```

Copy it to another machine, together with `.env`. Without the same `AUTH_SECRET`, saved Slack links can't be read any more.

To restore it:

```bash
docker compose stop server
docker compose exec -T postgres pg_restore -U visor -d postgres --clean --if-exists --create < visor.backup
docker compose start server
```

This deletes the current database and puts the one from the file in its place. A backup from an older version works too. On a new server, start Visor with your old `.env` first, then restore.

## Update

Make a backup first, then:

```bash
git pull
docker compose up -d --build --pull always
docker builder prune -af
```

Database changes are applied when the server starts. Visor is away for about 10 seconds. The SDK tries again for about 3 seconds, so some requests and errors from that gap are not recorded. Your app itself doesn't notice. The last command deletes what the build leaves on the disk.

To go back to the version before, check it out with git, run `docker compose up -d --build` and restore the backup you made before the update.

## Behind your own proxy

If nginx or another proxy on the server already uses ports 80 and 443, change the first line in `.env`:

```bash
COMPOSE_FILE=compose.prod.yaml:compose.proxy.yaml
```

Visor then listens on `127.0.0.1:8080` without HTTPS, and your proxy takes care of the certificate. It has to pass on the visitor's address, so the login limit can tell visitors apart. For nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    client_max_body_size 4m;
}
```

A proxy that runs in Docker can't reach that address. Add it to the `visor-prod_default` network and point it at `http://web:80`.

## If something is wrong

```bash
docker compose ps
docker compose logs server
docker compose logs web
```

- **The server is unhealthy or keeps restarting:** `docker compose logs server` names the setting that is wrong. If it says that authentication failed after you changed `POSTGRES_PASSWORD`, put the old one back.
- **The browser warns about the certificate:** the domain has to point to this server, and ports 80 and 443 have to be reachable from the internet. `docker compose logs web` says what failed.
- **People get "Too many login attempts" that aren't theirs:** remove the domain's AAAA record. Docker hides the address of IPv6 visitors, so the login limit counts all of them as one.

`docker compose down` stops everything and keeps your data. Adding `-v` deletes the data for good.
