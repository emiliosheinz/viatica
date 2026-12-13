# Viatica

Telegram bot that lets a couple log travel expenses in plain language and see how much is left to
spend today. Product requirements: `REQUIREMENTS.md` (source of truth for behaviour; read it before
building a feature).

## Stack

- Node 24, run directly from TypeScript via native type stripping (no build step, no `dist/`).
- TypeScript 7 for type checking only (`tsc` emits nothing).
- Hono HTTP server, Drizzle ORM over the `postgres` driver, Postgres 18, zod for validation.
- Biome for lint and format, Vitest for tests, pnpm for packages.
- Deployed to Railway from `main` (Dockerfile at the root, infra in `.railway/railway.ts`).

## Commands

| Command | What it does |
|---|---|
| `pnpm check` | Lint + type check + unit tests. Run before every commit. |
| `pnpm format` | Apply Biome formatting and safe fixes. |
| `docker compose up -d db` | Start local Postgres on `localhost:5432` (needed for integration tests). |
| `pnpm test:integration` | Integration tests against Postgres. Needs `DATABASE_URL` exported in the shell (e.g. `export $(cat .env)`). |
| `pnpm e2e:up && pnpm test:e2e` | Build the prod image, start it on `:3001` with Postgres, hit it over HTTP. `pnpm e2e:down` to stop. |
| `docker compose up` | Full local dev in Docker: Postgres + app on `:3000` with reload on save. |
| `pnpm dev` | Run the app on the host (reads `.env`; copy `.env.example`). |
| `pnpm db:generate` | Generate a SQL migration from `src/db/schema.ts` into `drizzle/`. |
| `pnpm db:migrate` | Apply pending migrations. |

Definition of done: `pnpm check` and `pnpm test:integration` pass; e2e passes when the change
touches boot, HTTP or Docker. CI runs all three on every PR, drafts included.

## Layout

```text
src/
  index.ts          boot: parse env, connect DB, start server (only file with side effects)
  env.ts            zod schema for every environment variable
  app.ts            createApp(deps) -> Hono app; routes live here or in modules it mounts
  db/client.ts      createDb(url) -> { db, ping, close }
  db/schema.ts      Drizzle tables (all tables go here until it gets too big to read)
  db/migrate.ts     runMigrations(url); also the CLI used by Railway pre-deploy
  jobs/daily.ts     runDailyJob(deps); also the CLI the daily Railway cron runs (saves FX rates)
  mcp/server.ts     createMcp(deps): the read-only MCP tools served at /mcp for Grok
  **/*.test.ts      unit tests, next to the code
test/integration/   tests that need a real Postgres
test/e2e/           tests that hit a running server over HTTP (E2E_BASE_URL)
drizzle/            generated SQL migrations (commit them, never edit applied ones)
.railway/railway.ts Railway infrastructure (service, cron service, Postgres, pre-deploy, healthcheck)
```

## Conventions

- Imports use the `.ts` extension (`import { x } from './x.ts'`); Node runs the source as-is.
- Only erasable TypeScript: no `enum`, `namespace` or constructor parameter properties (enforced by
  `erasableSyntaxOnly`). Use union types and `as const` objects instead of enums.
- Dependencies are passed in, not imported globally: `createApp({ pingDb })` takes what it needs so
  unit tests can pass fakes and need no IO. Only `src/index.ts` wires real implementations.
- New environment variables go in `src/env.ts` and `.env.example`; read config from the parsed env,
  never from `process.env` directly.
- Validate untrusted input (Telegram updates, LLM output) with zod at the boundary.
- Errors: fail fast at boot; at request boundaries catch, log with `console.error`, and return a
  clear status. Internal code lets errors bubble.
- Money and dates: follow `REQUIREMENTS.md` (BRL base currency, UTC timestamps).

## Database changes

1. Edit `src/db/schema.ts`.
2. `pnpm db:generate` (with `DATABASE_URL` set) and review the SQL in `drizzle/`.
3. `pnpm test:integration` applies it to local Postgres.
4. Railway runs `node src/db/migrate.ts` before each deploy; a failing migration keeps the old
   deploy live.

## Tests

- Unit: pure logic and HTTP handlers via `app.request()` with fake deps. No network, no DB.
- Integration: real Postgres; each test cleans up what it creates.
- E2E: black-box HTTP against the prod image. Can also target a deployed URL:
  `E2E_BASE_URL=https://<app> pnpm test:e2e`.

## Operations

### Go-live checklist

Manual steps, in order, for a first deploy or a new bot. Secrets go in the Railway dashboard, never in
`.railway/railway.ts` (it marks them `preserve()`).

1. **Create the bot.** In @BotFather: `/newbot`, keep the token. Then `/setprivacy` -> the bot ->
   `Disable`, **before** adding it to the group. Privacy changes do not reach groups the bot is already
   in; if it was added first, remove it and add it again.
2. **Add the bot to the group.** Check privacy is off: @BotFather `/mybots` -> the bot -> Bot Settings ->
   Group Privacy shows "disabled".
3. **Set the Railway variables** on the `viatica` service:
   - `TELEGRAM_BOT_TOKEN`: the BotFather token.
   - `TELEGRAM_WEBHOOK_SECRET`: `openssl rand -hex 32`.
   - `ANTHROPIC_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`.
   `DATABASE_URL` comes from the Postgres service; `viatica-cron` needs only that.
4. **Guard AI billing** (owner-side). The Anthropic key draws on the Max plan credits with **auto-reload
   off**, so exhausted credits stop the API instead of charging; check it under the console's billing
   settings. The Gemini key stays on the free tier (no billing account linked).
5. **Register the webhook** once the service is deployed and has a public domain (Railway -> `viatica` ->
   Settings -> Networking -> Generate Domain):

   ```sh
   curl -sS "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook" \
     -H 'content-type: application/json' \
     -d '{"url": "https://<domain>/telegram/webhook", "secret_token": "'"$TELEGRAM_WEBHOOK_SECRET"'", "allowed_updates": ["message", "edited_message"]}'
   curl -sS "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/getWebhookInfo"
   ```

   `getWebhookInfo` must show the Railway URL, `allowed_updates` `["message","edited_message"]` and no
   `last_error_message`.
6. **Seed the users.** Each person posts one message in the group. The app logs
   `webhook: ignored message from telegram_user_id <id>` for each unknown sender; read the ids from the
   Railway logs, then run `railway connect postgres` and:

   ```sql
   INSERT INTO users (telegram_user_id, name)
   VALUES (<id>, '<name>'), (<id>, '<name>')
   ON CONFLICT (telegram_user_id) DO NOTHING;
   ```

7. **Enable the read-only login** (the role itself comes from the migrations):

   ```sql
   ALTER ROLE viatica_readonly LOGIN PASSWORD '<password>';
   ```

8. **Enable the MCP endpoint** (optional, for Grok reports). With the read-only login from step 7, set on
   the `viatica` service:
   - `MCP_TOKEN`: `openssl rand -hex 32`.
   - `MCP_DATABASE_URL`: the Postgres URL with user `viatica_readonly` and its password.
   Then add a remote MCP tool in Grok with server URL `https://<domain>/mcp` and the header
   `Authorization: Bearer <MCP_TOKEN>`. Set both variables or neither; one alone fails boot.

**Done when:** a message from each seeded person is logged as an expense and gets a confirmation, a
message from any other account is logged as ignored, plain group messages (not commands or replies to
the bot) reach the webhook, and Anthropic shows no auto-reload.

## Delivery

- Branch from `main`, open a PR. `Pull request checks` runs Lint and format, Type check, Unit
  tests, Integration tests, Workflow files and End-to-end tests, then `Ready to merge`, the only
  required check. A new job must join `Ready to merge`'s `needs` list or it will not block merging;
  renaming `Ready to merge` silently drops it from the `main` ruleset.
- A person squash-merges the PR once `Ready to merge` passes, and Railway deploys `main`.
- Never push to `main`, force-push, merge PRs, or run `railway config apply` / `railway up` from an
  agent session.
