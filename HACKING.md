# Hacking on TTY

This guide is for people working on the TTY codebase itself. If you want to report a bug or open a pull request, start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Setup

You need Node 22 or newer and a local Postgres database.

```sh
git clone https://github.com/hackclub/tty.git
cd tty
npm install
```

Copy `.env.example` to `.env.local` and fill in what you need. Only `SESSION_SECRET` and `DATABASE_URL` are required to get the site running; everything else turns a feature on or off. `.env.local` is never committed.

Point `DATABASE_URL` at a local database, for example:

```
DATABASE_URL=postgres://postgres:postgres@localhost:5432/tty
```

## Running

```sh
npm run dev        # dev server with rebuilds and live reload
npm run build      # generate dist/: static HTML, bundled client, precompressed assets
npm run typecheck  # tsc --noEmit
```

The dev server serves the site at http://localhost:3000. With `DEV_USER` set in `.env.local`, the account pages, API and chat work locally without logging in through Hack Club Auth.

## Tests

There is no `npm test` script. The files in `tests/` run one at a time:

```sh
node --import ./scripts/load-env.mjs --test tests/<name>.test.mjs
```

Most tests need a local `DATABASE_URL` and create and delete their own rows.

Every test file that touches the database imports `tests/_db-guard.mjs` first. The guard refuses to run when `NODE_ENV` is `production`, when `DATABASE_URL` is unset or malformed, or when the database host is not loopback, so a test can never write to a production database. If you really mean to run a database test against a non-loopback host, set `TTY_TEST_DB_OK=1` in the environment; that is a deliberate override and should almost never be used.

**Never point tests at a production database.** Tests create and delete rows, and against the wrong target that means destroying real user data. If you are unsure which database a `DATABASE_URL` points at, stop and check before running anything.

## Test data: the UFAKE convention

Tests, seeds and local fixtures use Slack IDs starting with `UFAKE` and usernames prefixed with `UFAKE`. Seeded rows are excluded from production integrations: UFAKE makers are never pushed to Unified, never asked of Hackatime, never DMed and never announced. Never use a real person's Slack ID in a test.

## Code conventions

- **No code comments.** Code should explain itself through naming and structure.
- **ASCII-only terminal output.** Terminal output must read like a real CLI: lowercase, short, factual. No emoji, no decorative unicode, no exclamation marks. Errors print as `error: ...`.
- **Write "Hack Club"** with exactly that capitalization.
- Server-side code shared with `server/` must be plain `.mjs` (TypeScript imports carry a `.d.mts` declaration), because `server.mjs` runs on Node without a build step.
- Prefer editing existing files. Terminal features live in `src/lib/features/`, one file per command.

## Verifying a change

Run `npm run typecheck` and `npm run build`, then run the test files you touched, one at a time, against a local database. Check the change in a real browser before calling it done; for terminal behaviour, drive the page with puppeteer-core and read the screenshots.

## Deploying

Production runs one replica from `main`. Chat state is in memory, so never run two instances. Never push to production or change production data from a development machine; changes ship through pull requests reviewed by the maintainers.
