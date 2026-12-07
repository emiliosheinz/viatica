# Viatica

Telegram bot that lets a couple log travel expenses in plain language and see how much is left to
spend today. Product requirements: `REQUIREMENTS.md` (source of truth for behaviour; read it before
building a feature).

## Stack

- Node 24, run directly from TypeScript via native type stripping (no build step, no `dist/`).
- TypeScript 7 for type checking only (`tsc` emits nothing).
- Hono HTTP server, Drizzle ORM over the `postgres` driver, Postgres 17, zod for validation.
- Biome for lint and format, Vitest for tests, pnpm for packages.
- Deployed to Railway from `main` (Dockerfile at the root). The service and Postgres are configured
  in the Railway dashboard: pre-deploy `node src/db/migrate.ts`, healthcheck `/health`,
  `DATABASE_URL` referenced from the Postgres service.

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
  **/*.test.ts      unit tests, next to the code
test/integration/   tests that need a real Postgres
test/e2e/           tests that hit a running server over HTTP (E2E_BASE_URL)
drizzle/            generated SQL migrations (commit them, never edit applied ones)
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

## Delivery

- Branch from `main`, open a PR. `Pull request checks` runs Lint and format, Type check, Unit
  tests, Integration tests, Workflow files and End-to-end tests, then `Ready to merge`, the only
  required check. A new job must join `Ready to merge`'s `needs` list or it will not block merging;
  renaming `Ready to merge` silently drops it from the `main` ruleset.
- Non-draft PRs get auto-merge (squash) enabled; they merge when `Ready to merge` passes, and
  Railway deploys `main`. Open a draft PR when it should not merge yet.
- Never push to `main`, force-push, merge PRs, or change Railway settings / run `railway up` from an
  agent session.
