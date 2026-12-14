# Viatica

Telegram bot that lets a couple log travel expenses in plain language and see how much is left to
spend today.

The name comes from the Latin *viaticum*: the money and provisions a traveler carried for the
journey.

```text
Emilio: almoço 25 eur
Viatica: Registrado: 25,00 EUR · alimentação · almoço · R$ 156,25
         Restam hoje: R$ 312,50
         Restam no mês: R$ 9.000,00
```

## What it does

- Logs expenses from free text in a Telegram group, in any currency, converted to BRL with the day's
  exchange rate. Several expenses per message work ("almoço 50 reais e uber 20").
- Turns a monthly budget into a daily limit that adapts: overspending today lowers the following days.
- Counts advance purchases in the month they are used: stays are spread per night, flights over the
  stay at the destination.
- Edits and deletes by replying to the bot's confirmation or by editing the original message.
- Answers on demand: balance, monthly summary per person and category, latest expenses, and who
  should pay next under an agreed split.
- Optionally serves read-only MCP tools at `/mcp` so Grok can write reports from the data.

The bot replies in Portuguese. Behaviour is specified in [`REQUIREMENTS.md`](REQUIREMENTS.md), the
source of truth for every rule above.

## How it works

1. Telegram sends each group message to `POST /telegram/webhook`. Messages from anyone but the two
   registered users are ignored.
2. Simple messages ("25 eur lunch") go through a local parser; the rest are classified by Claude
   Haiku through the Vercel AI SDK, with Gemini Flash-Lite as fallback. The output is validated with
   zod.
3. The expense is converted to BRL with the rate saved by the daily cron (Frankfurter API), stored in
   Postgres, and the bot replies with the confirmation and the remaining balance.

Stack: Node 24 running TypeScript directly (no build step), Hono, Drizzle ORM, Postgres 18, Vitest,
Biome, pnpm. Deployed on Railway: the web service, a daily cron service and Postgres.

## Getting started

Requirements: Node 24, pnpm and Docker.

```sh
pnpm install
cp .env.example .env          # fill in the Telegram and AI keys
docker compose up -d db       # Postgres on localhost:5432
pnpm db:migrate
pnpm dev                      # app on http://localhost:3000
```

Or run everything in Docker with reload on save: `docker compose up`.

`GET /health` reports whether the app can reach the database. To talk to the bot locally, expose the
port with a tunnel and register it as the bot's webhook (see the go-live checklist in
[`AGENTS.md`](AGENTS.md#go-live-checklist)).

### Environment

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | Postgres connection string. |
| `PORT` | no | HTTP port, default `3000`. |
| `TELEGRAM_BOT_TOKEN` | yes | Token from @BotFather. |
| `TELEGRAM_WEBHOOK_SECRET` | yes | Secret Telegram echoes on every webhook call (`openssl rand -hex 32`). |
| `ANTHROPIC_API_KEY` | yes | Claude, the primary model. |
| `GOOGLE_GENERATIVE_AI_API_KEY` | yes | Gemini, the fallback model. |
| `MCP_TOKEN` | no | Bearer token for `/mcp`, at least 32 characters. Set with `MCP_DATABASE_URL` or not at all. |
| `MCP_DATABASE_URL` | no | Postgres URL for the `viatica_readonly` role used by the MCP tools. |

The app validates these at boot and exits naming every invalid variable.

## Development

| Command | What it does |
|---|---|
| `pnpm check` | Lint, type check and unit tests. Run before every commit. |
| `pnpm format` | Apply Biome formatting and safe fixes. |
| `pnpm test:integration` | Integration tests against local Postgres (needs `DATABASE_URL` exported). |
| `pnpm e2e:up && pnpm test:e2e` | Build the production image and test it over HTTP; `pnpm e2e:down` stops it. |
| `pnpm db:generate` | Generate a migration from `src/db/schema.ts` into `drizzle/`. |
| `pnpm db:migrate` | Apply pending migrations. |

Code layout, conventions and the database workflow are in [`AGENTS.md`](AGENTS.md).

## Deployment

Railway deploys `main` from the root `Dockerfile`; infrastructure is defined in
[`.railway/railway.ts`](.railway/railway.ts). Migrations run as a pre-deploy step, so a failing
migration keeps the previous deploy live.

Changes go through a pull request. CI runs lint, type check, unit, integration and end-to-end tests,
and the `Ready to merge` check must pass before a squash merge.

For a first deploy or a new bot (BotFather setup, secrets, webhook, seeding users, MCP), follow the
[go-live checklist](AGENTS.md#go-live-checklist).
