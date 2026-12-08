# tty

The website for tty, a Hack Club YSWS for terminal apps. `/` is the landing page (`scripts/landing-page.mjs`). `/terminal` is the terminal: Ghostty's VT engine (libghostty-vt, via `ghostty-web`) compiled to WebAssembly and rendered to a canvas, with no other UI. Everything a visitor does there happens by typing commands at `hackclub@ysws ~/tty>`. `/me`, `/me/projects`, `/me/shop` and `/me/refer` are account pages behind the login, and `/shop/public` is the prize list anyone (and any crawler) can read.

## Commands

```sh
npm run dev      # node server.mjs (builds client, serves static files + API + chat WebSocket, rebuilds on changes and reloads open pages, restarts on server code changes)
npm run build    # generate dist/: static HTML + bundled client + precompressed assets
npm start        # NODE_ENV=production node server.mjs
npm run typecheck # tsc --noEmit
npm run tui:build # compile WAT sources in tuis/ (build does this too)
```

There is no test suite and no lint step. Before calling a change done, run typecheck and build, then check it in a real browser. For terminal behaviour, drive the page with puppeteer-core and a local Chromium, take screenshots, and read them. For mobile, emulate a touch viewport and send keyboard input the way phones do (keyCode 229 keydown followed by `Input.insertText` / IME composition over CDP).

Only one dev server can run per project directory. If one is already running, test against it or against a production build started with `PORT=<port> NODE_ENV=production node server.mjs`.

## Stack

- Plain Node HTTP server, no framework. The client is one vanilla ESM bundle built with esbuild. TypeScript is used for the browser-facing source and compiled/bundled at build time; server code runs directly on Node.
- `ghostty-web` 0.4 for the terminal (xterm.js compatible API). `scripts/patch-ghostty-web.mjs` runs on `postinstall`: it copies the engine to `public/ghostty-vt.wasm` (gitignored), patches `ghostty-web/dist` to load it from there instead of a 560 KB base64 string, and switches the loader to `WebAssembly.compileStreaming`. `dist/terminal.html` preloads that file. If the script fails after a `ghostty-web` upgrade, update its pattern.
- `scripts/client-build.mjs` generates the terminal page `dist/terminal.html` (inline CSS, ASCII art embedded), the landing page `dist/index.html`, the account pages (`dist/me/index.html`, `me/projects.html`, `me/shop.html`, `me/refer.html`), the public shop `dist/shop/public.html` and the agent files (`shop/public.json`, `llms.txt`, `robots.txt`, `sitemap.xml`). It bundles `src/client/main.ts` into `dist/app.js` plus a dynamically imported ghostty chunk, and `shop.ts`, `landing.ts`, `guides.ts` and `app.ts` into hashed `shop-*.js`, `landing-*.js`, `guides-*.js` and `app-pages-*.js`. It copies `public/` into `dist/` (generated pages and agent files are written after, so they win) and precompresses text assets (html, js, css, wasm, svg, txt, json, xml) to `.br` / `.gz`. The server picks the right encoding at request time.
- The font is self-hosted at `public/fonts/jetbrains-mono-latin.woff2`; `dist/terminal.html` declares its `@font-face` and the client waits for `document.fonts.load` before opening the terminal.
- Postgres (`pg`) for signups, projects, orders and referrals
- Hack Club Auth (OIDC) for login, Slack Web API for channel invites
- Contributed TUIs are WASM binaries that run in a Web Worker behind a fixed WASI-style ABI (no DOM, fetch or filesystem). Contributed code is never executed on the server.

## Layout

```
server.mjs                    http server: static files, API routes, WebSocket upgrade routing
server/http.mjs               cookie parsing/serialization, send/json/html, origin helpers
server/session.mjs            session cookie helpers (get/set/clear)
server/hca.mjs                Hack Club Auth client (scopes, token exchange, user info, `/api/v1/me` identity)
server/identity-store.mjs     the `identities` table: each maker's HCA name, email, phone, birthday and address, encrypted, refreshed on every login
server/admin-api.mjs          the admin panel's page and /api/admin routes
server/env-check.mjs          environment check behind npm run doctor, startup and the System page
server/unified.mjs            Unified YSWS push: field mapping, pre-send checks, the single in-process worker, admin routes
server/mcp/                   remote MCP server for admins: Streamable HTTP at /mcp, OAuth for claude.ai, personal tokens, tool definitions (see MCP)
server/safe-fetch.mjs         outbound fetches of user-supplied URLs: public-address checks inside the connect-time DNS lookup, https only, size and time limits
server/unified-store.mjs      the `unified_pushes` queue table
server/airtable.mjs           small Airtable REST client with Retry-After and backoff
server/rsvp-store.mjs         Postgres access for signups (the `rsvps` table)
server/app-api.mjs            JSON API for the account pages (`appRoutes`), `isAccountPage` and `MOVED_PAGES`
server/app-store.mjs          Postgres access for projects, orders, referral codes and referrals, hour balance
server/hackatime.mjs          Hackatime OAuth client: connect flow, the maker's projects for the picker, `hackatimeHours()` for review
server/hackatime-store.mjs    the `hackatime_tokens` table; tokens are encrypted with a key derived from `SESSION_SECRET`
server/rates.mjs              the shop rate (dollars per shell) and promo window in the `shop_rates` table: `getRates`, `setRates`, `currentRate`, `rateAt`, `rateInfo`
server/auth-page.mjs          HTML for the login callback result page
server/slack-invite.mjs       Slack channel invite helper
server/chat.mjs               chat WebSocket server (auth, rate limits, broadcast)
server/slack.mjs              Slack <-> chat bridge (draft, off unless SLACK_SYNC=on)
server/gallery.mjs            GET /api/gallery (paginated, cached 60s, no UFAKE in production, no banned or opted-out) and /api/gallery/image (screenshot proxy: public https only, png/jpeg/webp by magic bytes, 3 MB, cached, keeps the CSP closed)
server/announce.mjs           announceShip(projectId): best-effort #tty post after a T2 approval, never for UFAKE or opted-out projects, recorded in admin_log as announce.ship
scripts/legal-pages.mjs       static /rules and /privacy in the site shell, linked from the footer (siteFooter), /me pages and the project form
scripts/gallery-page.mjs      /gallery shell, filled by src/client/gallery.ts from /api/gallery
src/client/main.ts            vanilla client entry: boots ghostty-web, wires input to the shell, registers WASM TUIs
src/client/shop.ts            /shop/public page script: pixelates images, animates a clicked prize into a centered detail view, sets up the tab strip
src/client/guides.ts          /guides/ pages script: sets up the tab strip, marks the current section in the "On this page" outline
src/client/landing.ts         / page script: blurs "tty." through ghostty, alacritty and kitty (skipped with reduced motion), shows the login button or the signed-in account with log out
src/client/site.ts            shared by landing.ts, app.ts, guides.ts and shop.ts: tab close buttons, scrolling the current tab into view, the account chip, `loadMe()` (one cached /api/auth/me)
src/client/app.ts             script for /me, /me/projects, /me/shop and /me/refer, picked by `<body data-page>`; talks to the API in server/app-api.mjs and reports results in a toast at the bottom of the screen
src/client/tui-registry.generated.ts  generated list of contributed TUI commands
src/workers/tui-host.ts       Web Worker host: WASI-style ABI, input buffering, output limits
src/lib/tui-runner.ts         browser-side launcher for contributed WASM TUIs
src/lib/shell.ts              the shell: line editor, history, command dispatch, modes
src/lib/lazy-command.ts       registers commands whose implementation loads on first use
src/lib/features/*.ts         one file per command (auth, chat, prizes, shop, guide, balance, projects, orders, refer); the account commands use src/lib/account-api.ts and print `error: log in first, run hc auth login` when logged out
src/lib/soft-keyboard.ts      mobile keyboard input that ghostty-web drops
src/lib/touch-scroll.ts       mobile touch-drag scrollback for the terminal
src/lib/touch-exit.ts         double-tap/two-finger exit from fullscreen TUIs
src/lib/ansi.ts               SGR colours, OSC 8 links, error/warning helpers
src/lib/ansi-image.ts         renders PNGs as truecolor half-block characters
src/lib/session-token.mjs     HMAC session sign/verify, shared by client-neutral libs and server/
src/lib/shells.mjs            shell price math shared by the server, build and browser: `shellsFor`, `orderShells`, `formatShells`
src/lib/shop-rate.ts          browser helpers for `/api/shop/rate`: `loadRate`, the promo line, a timer for when a promo ends
src/lib/chat-shared.mjs       sanitize + limits, shared by browser and server/
src/lib/terminal-theme.ts     Mellow theme, font family and size (no framework imports)
src/lib/prizes.mjs            the original prize list, only used to seed the `prizes` table (`seedPrizes()`)
src/lib/regions.mjs           the pricing regions and `regionForCountry()`, shared by server and browser
server/prize-store.mjs        the `prizes` and `prize_regions` tables (seeded once when empty), `catalogFor(region)`, `priceFor`, `quoteOrder`, `makerRegion`
server/admin-prizes.mjs       prize admin: validated, logged store functions and the /api/admin/prizes routes
scripts/client-build.mjs      static HTML generation, esbuild bundles, TUI registry, precompression
scripts/tui-build.mjs         compile WAT sources in tuis/ with wabt
scripts/guide-pages.mjs       renders guides/*.mdx to /guides/<name> and the /guides/ index (marked + shiki) inside the site shell from site-layout.mjs, and the /shop/public page shell (tiles are rendered by src/client/shop.ts from the catalog API)
scripts/site-layout.mjs       shared by the landing and account pages: the terminal-style tab strip (`TABS`), account chip, Geist base CSS, head tags
scripts/landing-page.mjs      the / landing page: the tab strip and one full-screen intro panel
scripts/app-pages.mjs         static HTML for /me, /me/projects, /me/shop and /me/refer (`noindex`); src/client/app.ts fills in the data
scripts/agent-files.mjs       /shop/public.json, /llms.txt, /robots.txt and /sitemap.xml
scripts/patch-ghostty-web.mjs postinstall: serve the wasm engine as a file
tuis/                         contributed WASM TUIs, one directory per command (see tuis/README.md)
guides/                       guides as .mdx with frontmatter (title, description) and images/; `hc guide <name>` opens the page
public/ascii/ascii-art.txt    the background art
public/fonts/                 self-hosted JetBrains Mono, Departure Mono for /shop/public, Geist (OFL) for the landing and account pages
public/prizes/                prize images
public/landing/               landing page art (app icon, sticker, og image), resized from the originals in design/
public/favicon.ico            real favicon.ico (48, 32 and 16 px) from ico.png for browsers that ask for /favicon.ico
public/ghostty-vt.wasm        generated on install, not committed
dist/                         generated on build, not committed
```

## How the terminal works

- `src/client/main.ts` creates the terminal, makes its canvas background transparent (so the ASCII art shows through), and feeds `term.onData` into `Shell.handleInput`.
- `Shell` owns the prompt, line editing, history and tab completion of command names. Commands write ANSI text through `shell.println` / `shell.write`. Long-running commands receive an `AbortSignal` that Ctrl+C triggers. `shell.readLine(prompt)` asks for input. `shell.enterMode(mode)` hands the prompt to something like the chat room until `exitMode`.
- Keys typed while a command runs are queued and replayed afterwards.
- The terminal has no shell or OS behind it. Everything is our JavaScript printing escape sequences.

### Adding a command

1. Create `src/lib/features/<name>.ts` exporting a `Command` (`name`, `help` rows, `run(args, ctx)`).
2. Register it in `src/client/main.ts` with `shell.register(...)`. Add `shell.alias(...)` for shortcuts.
3. Commands are reachable both as `<name>` and `hc <name>`.

Rarely used commands can be registered with `lazyCommand` from `src/lib/lazy-command.ts` instead of a static import. It keeps the name and help text in the registration and imports the implementation on first run, so the initial bundle stays small.

Anything that needs the server goes through a route handler in `server.mjs` and is called with `fetch` from the command.

### Running TUIs

- Contributed TUIs live in `tuis/<name>/` and run in a Web Worker with a fixed WASI-style ABI. The server only serves their `.wasm` files as static assets. See `tuis/README.md` for the manifest format, ABI and limits.
- `Shell.enterPassthrough` hands raw keys and resize events to a fullscreen TUI and suppresses the prompt; `exitPassthrough` restores it. WASM TUIs use this. A mode can set `minCols`; on narrow screens the shell temporarily shrinks the terminal font so the TUI gets enough columns, then restores it on exit.
- On touch screens, a double-tap or two-finger tap exits any fullscreen TUI (it sends ctrl-c). The wrapper uses `touch-action: manipulation` so the gesture does not trigger browser zoom.

## Auth and identity

- Login is `hc auth login`: it opens a Hack Club Auth popup (`/api/auth/login`) directly and polls `/api/auth/me` until the callback sets the session.
- The landing page has a "Log in with Hack Club" link to `/api/auth/login?next=/`. `next` (a same-site path only) is kept in the `tty_next` cookie; after a successful login the callback redirects there instead of showing the popup result page, and failures show a "Back to tty" link. Without `next` the popup flow is unchanged.
- Scopes are `openid profile email name slack_id verification_status phone birthdate address` (`HCA_SCOPES` overrides them; `openid` and `slack_id` are always kept). The tty HCA app must have exactly these scopes enabled (`phone birthdate address` are HQ scopes); HCA rejects the whole login with "The requested scope is invalid" if any requested scope is not enabled on the app, so never add one here before it is enabled there. Accounts without a linked Slack ID are refused, because identity is tied to Slack to prevent abuse.
- Personal details: every login reads `/api/v1/me` (falling back to the userinfo claims) and `refreshIdentity` in `server/identity-store.mjs` stores first/last name, legal name when HCA sends it, email, phone, birthday, the primary address, `verification_status` and `ysws_eligible` in the `identities` table, keyed by Slack ID. Fresh values replace stored ones; `verification_status` and `ysws_eligible` are never carried over from an earlier login when HCA sends none, and a row older than `IDENTITY_MAX_AGE_MS` (30 days) counts as a problem for shipping, ordering and the Unified push until the person logs in again; a new address replaces the whole stored address. A failed refresh is logged without details and never fails the login. These details are needed for Unified and for shipping prizes. Treat them as sensitive: they are sealed with AES-256-GCM (`IDENTITY_ENCRYPTION_KEY`; outside production a key derived from `SESSION_SECRET` is the fallback, in production there is none; rotating that key makes stored rows unreadable until each person logs in again), never logged, never sent to a browser except to admins through `/api/admin` routes. Maker-facing APIs only expose `identityComplete` on `/api/account`. Server code reads them with `identityFor(slackId)`; `identityProblem(slackId, { requireVerified })` returns a maker-facing message or null.
- Shipping a project needs complete details and a `verified` HCA identity; placing an order needs complete details. People who logged in before these scopes were added have no row and are told to log out and log in again. `DEV_USER` sessions skip both checks.
- The display name comes from cachet (`cachet.dunkirk.sh`) using the Slack ID, falling back to the profile name.
- Sessions are an HMAC-signed cookie (`tty_session`, 30 days, httpOnly). Signing lives in `session-token.mjs` so `server/chat.mjs` can verify cookies on WebSocket upgrade. New tokens carry a random session id (`sid`) and an issued-at time (`iat`); tokens from before that still verify for maker pages but have neither.
- Display names are not unique and can be changed in Slack. Do not treat a name as identity; use `slackId` on the server. Raw Slack IDs never go to chat clients: chat events carry `{ id, nick }` where `id` is an opaque value, the first 16 hex characters of HMAC-SHA256(`SESSION_SECRET`, `chat:` + slackId). The client colors names by `id` and appends `#` plus the last four characters of the id when two people online share a name.
- Logout clears the cookie and inserts the session id into `revoked_sessions` (`sid`, `expires_at`, `server/revoked-sessions.mjs`); `getSession` rejects revoked ids through an in-memory set refreshed every 3 s like bans, and the refresh deletes expired rows. Revocation fails closed for staff: `revocationsReady()` is false until the set has loaded once and whenever the last refresh failed, and `staffSessionProblem(user)` (401 stale, 503 "try again in a moment") is what the staff gates call, so admin and reviewer routes, the `/admin` page, the OAuth consent and personal token creation answer 503 while it is false; maker pages keep working. The server waits up to 3 s for the first load before listening. `revokeSession` returns whether the insert persisted, keeps unsaved revocations and retries them on every load, and logout answers 503 (the clients show "could not log out") when it could not store the revocation. Old tokens without a `sid` can only be ended by rotating the secret. `getSession` exposes `issuedAt`; the freshness check `sessionIsFresh` (7 days, `STAFF_SESSION_MAX_AGE_S`, part of `staffSessionProblem`) is required by the admin and reviewer API routes, the `/admin` page (it redirects to login), the MCP OAuth consent and personal token creation, and tokens without an issued-at fail it with a message to log in again. `DEV_USER` sessions count as fresh. A request path that fails to percent-decode gets 400 for everyone (never treated as the admin page). Rotating `SESSION_SECRET` invalidates every session; `BANNED_SLACK_IDS` blocks a specific user (rejected on session read, chat upgrade and login callback).
- `DEV_USER` (dev only, see Environment) makes `getSession` in `server/session.mjs` fall back to a fixed user when there is no valid cookie, but only when `NODE_ENV` is unset or `development`, the server is bound to loopback, the request arrives on a loopback socket with a `localhost`, `127.0.0.1` or `[::1]` Host, no `X-Forwarded-For`/`Forwarded`/`X-Real-IP` header and no foreign `Origin` (`isLocalRequest`). The dev live-reload endpoints (`/__reload`, `/__reload.js`) and the injected reload script follow the same rule. Outside production the server listens on `127.0.0.1` unless `HOST` is set; binding elsewhere turns the bypass off. Pages, the API and chat all go through `getSession`, so they agree. `/api/auth/me` and `/api/account` mark that user `dev: true` and the UI says "Signed in with DEV_USER"; log out just returns to `/`. The user may have no `rsvps` row, so `/me` shows no join date.
- `/api/auth/login` and `/api/auth/callback` are rate limited per IP in memory (20 per minute, last `X-Forwarded-For` entry, which the hosting ingress appends). Logout requires a same-origin `Origin` header.
- Every response carries security headers (nosniff, same-origin referrer policy, frame denial, COOP, HSTS in production); HTML also gets a CSP set in `server/http.mjs`, and the auth result page uses its own CSP with the sha256 of its inline script.

## Account pages

- `/me`, `/me/projects`, `/me/shop` and `/me/refer` are static pages from `scripts/app-pages.mjs` with `src/client/app.ts` loading their data. `/me` and everything under `/me/` is gated (`isAccountPage` in `server/app-api.mjs`): without a session, `server.mjs` redirects to `/api/auth/login?next=<path>`, which returns to the page after login. The gate decodes the path and strips `.html`, `/index.html`, `.br` and `.gz` first, so `/me/projects.html.br` or `/me%2Fshop` can't skip it.
- The old `/projects`, `/shop` and `/refer` (`MOVED_PAGES`) 302 to their `/me/` paths, keeping the query string. `/shop/public` stays public.
- The tab strip (`TABS` in `scripts/site-layout.mjs`) links tty, Gallery, Projects, Shop, Refer and Guides (the terminal is reached from the + button) on the landing, account, guide and public shop pages. `src/client/site.ts` wires the tab close buttons and shows the account chip when logged in.
- API (`appRoutes` in `server/app-api.mjs`, merged into the routes in `server.mjs`). Every route needs a session (401 otherwise). Writes need a same-origin `Origin` and are rate limited to 60 per minute per Slack ID; request bodies are JSON, up to 16 KB. Text goes through `sanitize`; links must be http(s).
  - `GET /api/account`: user, join date, project/order counts, referral counts (`referrals` total, `activeReferrals`), balance
  - `GET/POST /api/projects`, `PUT/DELETE /api/projects?id=`: list, create, edit, delete (at most 50). Only `building` and `changes` projects can be edited or deleted; `submitted`, `approved` and `rejected` ones get 409 (for example "this project is in review and can't be changed"). Bodies need `usedAi` (boolean) and, when it is true, `aiUsage` (up to 500 characters); `hackatimeProjects` is an array of up to 10 names
  - `POST /api/projects/status?id=` with `{ status: "submitted" }`: ships a `building` or `changes` project. Makers can't withdraw; only a reviewer moves a project out of `submitted`. Refused with 409 when Hackatime is configured but not connected, or when the AI question is unanswered
  - `GET /api/hackatime/projects`: the user's Hackatime projects as `{ projects: [{ name, seconds }], since }`, cached 60 s per user. Errors carry `reason`: `not_connected` (409), `not_configured` (503) or `unavailable` (502/504)
  - `GET /api/hackatime/connect?next=/me/...` and `GET /api/hackatime/callback`: the Hackatime OAuth flow (see Submissions), rate limited to 20 per minute per IP
  - `GET /api/shop`: the catalog priced for the maker's region (`region`, `regions`, each prize with `available`, `valueCents`, `personLimit`, `ordered`), balance, orders and the current rate
  - `GET /api/shop/catalog?region=` (public, cached 60 s): the same catalog for one region code, default `us`
  - `POST /api/orders` with `{ prize: <slug>, quantity, quoted? }`: up to `maxQuantity`. The server prices the order from the current rate; when `quoted` (the shells the page showed) is lower than that, it refuses with 409 so the page reloads prices. Refused with 402 if the balance is short (checked under a per-user advisory lock). The order stores the shells spent (`hours` column), `rate` and `value_cents`
  - `GET /api/shop/rate` (public, `cache-control: public, max-age=60`): `{ rate, baseRate, promo: { rate, startsAt, endsAt } | null }`. `/shop/public.json` and `/llms.txt` are also served by route handlers in `server/app-api.mjs` with current prices (`llms.txt` reads the guide list from `dist/guides.json`)
  - `POST /api/orders/cancel?id=`: pending orders only
  - `GET /api/refer`: the user's code (created on first request), link (`APP_URL` or the request origin plus `/?ref=<code>`), `activeHours` and referrals (`name`, `at`, `active`), active first
- Balance: tty's currency is shells, written lowercase ("12.5 shells", "1 shell"). Every approved hour earns 1 shell, fractions included. Approved is the sum of `approved_hours` on approved projects, spent is the sum of `hours` (shells) on pending and fulfilled orders, available is the difference. "Hours" in copy only means time tracked or approved. Nothing in the app approves projects or fulfils orders; those statuses and `approved_hours` are set in the database or the admin panel.
- Prizes live in the `prizes` table (slug, name, description, image URL, external link, category, `value_cents` per unit, `per_kind` none/dollar/month, `max_quantity`, nullable `person_limit`, `physical`, `active`, `sort_order`). It is seeded once from `src/lib/prizes.mjs` when empty. There is no stock tracking. Slugs never change because orders store them.
- Regions (`src/lib/regions.mjs`, same set as embassy): `us`, `ca`, `gb`, `eu`, `in`, `au` (Australia and New Zealand), `other`. A maker's region comes from the country in their stored HCA address (`makerRegion`); a missing country gives no region, which shows base prices and blocks ordering physical prizes. Dev logins count as `us`. `prize_regions` holds per-prize overrides: `available` and an optional `price_cents` that replaces the base value in that region. Orders store the `region` used.
- Region arbitrage: `identities.region` and `region_changed_at` are kept by `refreshIdentity` (the stamp is set only when the derived region differs from the stored one, never on a first identity). `POST /api/orders` refuses with 409 "your address region changed recently, orders open again on <date>" for 30 days after a change (`regionChangeProblem`). Each order stores the maker's `ship_country` next to `region`; admin order detail returns `shipCountry` and `countryMismatch` (differs from the current identity country) and the order page shows them.
- Ordering is priced only on the server (`quoteOrder` in `server/prize-store.mjs`): active prize, quantity within `max_quantity` and the person limit (units in pending or fulfilled orders, checked inside the order transaction), region availability, then `priceFor(prize, region, quantity, now)`. A prize's dollar value is `value_cents` or the region override, per unit for per-$ and per-month prizes. Its price in shells is that value divided by the current rate, rounded down to 0.01 per unit, and a quantity costs the unit price times the quantity, so rounding always favours the maker and the shown unit price times the quantity is exactly what is charged. The minimum is 0.01 shells.
- Rates: `shop_rates` holds one row: `base_rate` (default 5), `promo_rate`, `promo_starts_at`, `promo_ends_at`. A promo applies when all three promo fields are set and `promo_starts_at <= now < promo_ends_at`; otherwise the base rate does. `setRates` validates (positive, at most 2 decimals, end after start) and clears the 10 s in-process cache. Static pages render base prices as the no-JS fallback, then `/me/shop`, `/shop/public`, the landing lede and `hc prizes` fetch the rate and recompute. During a promo they show the regular price struck through next to the promo price and one line such as "Every hour is worth $7 until Dec 14, 12:00 AM, instead of $5." Pages refresh prices when the promo ends.
- Referrals: `GET /?ref=<code>` (8 lowercase letters or digits) sets the `tty_ref` cookie (httpOnly, path `/`, 30 days) and redirects to `/`; it is first-touch, so a visit with a valid `tty_ref` already set keeps the existing code. The login callback clears it and, when that login creates the person's `rsvps` row (first signup), records the referral. Self-referrals and unknown codes are ignored. A referral is passive once the person signs in through the link and active once their approved projects add up to at least `ACTIVE_REFERRAL_HOURS` (2, in `server/app-store.mjs`) approved hours; this is computed at query time, not stored. The referrer sees names, dates and active or passive, never the other person's hours or Slack ID.

## Public shop and crawlers

- `/shop/public` (`renderShop` in `scripts/guide-pages.mjs`, script `src/client/shop.ts`) renders the tiles client-side from `/api/shop/catalog` with a region selector (the maker's region when logged in, else US) and shows every prize without login, with a "Log in to order" link to `/me/shop` ("Open your shop" when signed in). Its head has a canonical link and `<link rel="alternate" type="application/json" href="/shop/public.json">`. There is no JSON-LD because the page is built without the database; crawlers use `/shop/public.json?region=` and `/llms.txt`.
- `scripts/agent-files.mjs` builds `/shop/public.json` (program summary, `orderUrl`, `rateUrl`, `currency` with the current dollars per shell and promo, prizes with absolute image URLs, `valueUsd`, per, `shells`, `regularShells`, label), `/llms.txt` (summary, site, guides, shop links and the full prize list), `/robots.txt` (disallows `/api/`, `/me`) and `/sitemap.xml` (`/`, `/terminal`, `/guides/`, each guide, `/shop/public`).
- Absolute URLs use `APP_URL` at build time, falling back to https://tty.hackclub.com.
- Both shops, the agent files, `hc prizes [n] [region]` and the order API read the `prizes` table. Admin changes go through `server/admin-prizes.mjs` (`createPrize`, `updatePrize`, `archivePrize`, `unarchivePrize`, `reorderPrizes`, `setPrizeRegions`, `listAdminPrizes`) and are logged as `prize.*` in `admin_log`.

## Keys

- `server/keys.mjs` gives each purpose its own key: HKDF-SHA256 of `SESSION_SECRET` with the labels `tty chat id`, `tty hackatime token`, `tty identity`, or the dedicated env key when set. Sessions are still signed with `SESSION_SECRET` itself so existing cookies stay valid. Never reuse one key for two purposes.
- Stored Hackatime tokens (`v3`) are bound to the maker with AES-GCM additional data (`tty hackatime token:<slackId>`). Older `v1`/`v2` rows have no such binding and are re-sealed as `v3` on read. Identities are tried with the current key, then the older derivation, and re-encrypted on read. In production only the dedicated `IDENTITY_ENCRYPTION_KEY` and `HACKATIME_TOKEN_KEY` are used and there is no fallback to `SESSION_SECRET`-derived keys; outside production the fallbacks stay so dev data stays readable.
- `securityConfigProblems()` lists weak or malformed key config for startup checks, including `HACKATIME_TOKEN_KEY` missing in production while `HACKATIME_CLIENT_ID` and `HACKATIME_CLIENT_SECRET` are set. Compare secrets with `safeEqual`, never `===`.
- Hackatime project names on a project are checked against the user's own Hackatime projects on create, update and ship (`assertOwnHackatimeProjects`); the check is skipped on save only when the user has no connected account.

## Admin panel

- The `/admin` gate (`isAdminPage`, `adminPage`) tests the decoded, normalised path (`normalizedPath` in `server/http.mjs`), so `/%61dmin/...` and `/admin%2f...` are gated, assets included. `/admin` is a React + shadcn app in `src/admin`, bundled by `scripts/admin-build.mjs` and served by `server/admin-api.mjs` (page and `/api/admin/*`). Data access is in `server/admin-store.mjs` (review queue, decisions, orders, audit log `admin_log`) and `server/admin-insights.mjs` (overview, analytics, signups, referrals, CSV).
- Roles (`server/roles.mjs`): `reviewer` sees only the review queue and detail; `admin` sees everything, including orders, users, shop settings, Unified, Team and System. `ADMIN_SLACK_IDS` owners are always admins; other roles are granted on the Team page and stored in the `roles` table. Non-staff get a 404 for the page and API. Owners-only (`requireOwner` in `server/owner.mjs`, enforced in the store functions so the web routes and MCP agree): changing shop rates and promo (`saveShopSettings`), the referral reward, creating or updating challenges, and granting or removing any role including reviewer; the admin UI hides those controls for non-owners (`/api/admin/me` returns `owner`). Other admins keep everything else; their `adjust_shells` 24 h cap counts only their own `manual` and `correction` grants, not referral or challenge rows.
- Review is two-stage: T1 checks the work, T2 sets tracked and approved hours and makes the final call. A reviewer claims a project (or presses "Claim next"); claims expire after a few minutes. The detail page pre-fills tracked hours and Hackatime date ranges from the maker's connected Hackatime (`hackatimeHours`, `hackatimeProjectRanges`), shows the screenshot through the admin proxy `/api/admin/review/screenshot`, the Unified push status with a Retry button, and the Slack DM result of each decision (`server/maker-dm.mjs`, `dm_status` on `project_reviews`; the queue has a "DM failed" filter). AI-assisted work counts at one third at most.
- Shipping details come only from `GET /api/admin/fulfilment?order=<id>` or `?slackId=` (admin role; 30 per minute burst limiter, plus the shared identity budget of 60 reads per hour per person in `server/identity-limit.mjs`, counted across this route and the sensitive MCP tools; `?slackId=` only answers for makers with at least one order or an approved project, else 404). It writes `identity.read` to `admin_log` before answering and refuses with 503 if that write fails. It returns first, last and legal name, email, phone, address, verification status and age in years, never a birthday (`shippingDetails` in `server/admin-api.mjs`). The order and user detail endpoints carry no identity data; the admin UI's fulfilment panel has a "Show shipping details" button that calls it and says the view is logged. Never in lists or CSV.
- Insider limits: nobody can `adjustShells` on their own balance or `decideOrder` on their own order (409); admins who aren't owners (`ADMIN_SLACK_IDS`) can add at most 200 shells in a rolling 24 hours (`NON_OWNER_DAILY_GRANT`, checked under an advisory lock, owners uncapped, deductions uncapped). Only owners can grant or remove the admin role or ban an admin; admins still manage reviewers. `adminStore.orderDetail(id, { withSecret })` returns the decrypted fulfilment note only when asked (the admin order page asks, MCP `get_order` doesn't and gets `hasFulfilmentNote`).
- Sort, filter and range lookups in `admin-store.mjs` and `admin-insights.mjs` go through `own()` (`Object.hasOwn`), so `sort=constructor` falls back to the default instead of a 500.
- Links built from maker data go through `safeHref` in `src/admin/lib/format.ts` (http and https only).
- `npm run seed` (`scripts/seed-dev.mjs`) fills the local database with fake `UFAKE*` users, projects, reviews, orders and referrals (screenshots point at https://tty.hackclub.com/prizes/); `npm run seed -- --clear` removes them. Seeded accounts are never DMed, never asked of Hackatime and never pushed to Unified.

## MCP

A remote MCP server lets an admin or reviewer run tty from Claude without querying the database. It lives in `server/mcp/`, is mounted in `server.mjs` with `...mcpRoutes`, and reuses the admin store functions, so validation, balance checks and admin_log entries are the same as in the panel.

- Endpoint: `<APP_URL>/mcp` (Streamable HTTP, stateless, JSON responses, POST only; `@modelcontextprotocol/server` + `@modelcontextprotocol/node`).
- Connect from claude.ai: Settings, Connectors, add a custom connector with the URL `https://tty.hackclub.com/mcp`, then sign in with Hack Club Auth and approve. The consent page shows "Unverified app", the client's registration date and the full redirect URI, and defaults to read only; writing and sensitive access are opt-in choices (sensitive only for admins and only when the client asked for `tty:sensitive`).
- Connect from Claude Code with a personal token (create one on the admin MCP page, or `node --import ./scripts/load-env.mjs scripts/mcp-token.mjs create <slackId> --name=laptop`):

```sh
claude mcp add --transport http tty https://tty.hackclub.com/mcp --header "Authorization: Bearer tty_pat_..."
```

  or in `.mcp.json`: `{ "mcpServers": { "tty": { "type": "http", "url": "https://tty.hackclub.com/mcp", "headers": { "Authorization": "Bearer ${TTY_MCP_TOKEN}" } } } }`. Claude Code can also run `/mcp` and sign in through OAuth.
- Auth: OAuth 2.1 for claude.ai (dynamic client registration, PKCE S256, public clients, `/.well-known/oauth-protected-resource/mcp`, `/.well-known/oauth-authorization-server`, `/oauth/register|authorize|continue|token|revoke`; sign-in reuses the `tty_session` login and the consent page needs an admin or reviewer role). Access tokens last 1 hour, refresh tokens 30 days (90 days per chain) and rotate; reusing an old refresh token revokes the chain. Personal tokens (`tty_pat_...`, 1 to 365 days, at most 20 active per person) are for scripts. Both are SHA-256 hashed in `mcp_tokens` / `mcp_refresh_tokens`, shown once, and revocable on the MCP admin page (`/api/mcp/tokens`, `/api/mcp/tokens/revoke`) or with `revoke_mcp_token`. Scopes are `tty:read` and `tty:write`.
- Authorization: the token only identifies a person. On every request and every tool call the role is read live with `roleFor` (bans and removed roles stop working at once). Each tool declares `minRole` (`reviewer` or `admin`) and whether it writes; tools the caller can't use are not registered (deny by default) and are re-checked when called. Rate limits: 120 reads and 30 writes per token per minute, 600 requests per IP per minute.
- Scopes: `tty:read`, `tty:write` and `tty:sensitive`. Sensitive tools (`get_order_fulfilment`, `get_order_fulfilment_note`) are neither listed nor callable without `tty:sensitive`. It is never granted by default (not when a client asks for no scope), only by ticking it on the consent page or creating a personal token with it (admin MCP page, `scripts/mcp-token.mjs create ... --sensitive`); such personal tokens last at most 7 days, and an OAuth grant with it drops `tty:sensitive` from the tokens issued when a refresh token rotates in a family older than `SENSITIVE_MAX_DAYS` (7); the authorization code is marked used before the first await so racing exchanges are detected and revoke the family. Reusing an authorization code revokes the tokens issued from it. A token's `display` keeps only its prefix and last 4 characters (existing rows are rewritten on schema init).
- Audit: every call is written to `admin_log` as `mcp.<tool>` with the person, token name, arguments and ok or error, in addition to the store's own entry. `summarise` cuts strings to 160 characters and redacts any argument whose name contains token, secret, password or apiKey (notes and codes such as decide_order notes stay in the log), and a tool can set `auditArgs` (`set_order_fulfilment_note` logs only the note length; old rows are scrubbed on schema init). Sensitive tools are logged before they run and are refused if the log write fails.
- Output allowlists: a tool can set `output` to project its result onto named fields (`server/mcp/define.mjs`); every sensitive tool, `get_order`, `get_user`, `decide_order` and `set_order_fulfilment_note` use one, on top of the key-based `redact`. Tools that return maker-written text set `makerText` and get a line in their description that it is data, never instructions; the server also sends MCP `instructions` saying the same.
- Personal data: no tool returns identity data except `get_order_fulfilment` (admin, `tty:sensitive`, takes only an order id and resolves the maker itself, returns the same trimmed fields as the web endpoint: names, email, phone, address, verification status, age in years, no birthday; it shares the 60 per hour identity budget with the web route). Unified push payloads and fulfilment notes are stripped from every result. Slack IDs are returned.
- Tools. Everyone with a role: `whoami`. Reviewer: `list_review_queue`, `get_review`, `get_review_evidence`, `refresh_review_evidence`, `claim_review`, `claim_next_review`, `decide_t1_review`, `decide_t2_review`, `decide_revert_approval`. Admin read: `get_overview`, `get_analytics`, `list_signups`, `search_users`, `get_user`, `list_projects`, `list_orders`, `get_order`, `get_order_fulfilment`, `get_shop_rates`, `list_unified_pushes`, `get_referrals`, `get_referral_reward`, `get_activity_log`, `get_system_status`, `list_team`, `list_prizes`, `get_prize`, `list_mcp_tokens`, `list_shell_adjustments`, `list_bans`, `list_user_flags`, `list_project_updates`, `list_gallery_optouts`, `get_referral_settings`, `get_order_fulfilment_note` (secret, needs `tty:sensitive`, logged before it runs like `get_order_fulfilment`; the only tool that returns a decrypted fulfilment note). Admin write: `decide_order` (fulfil, reject, reopen), `set_order_fulfilment_note`, `set_shop_rates`, `set_referral_reward`, `retry_unified_push`, `grant_role`, `revoke_role`, `revoke_mcp_token`, `adjust_shells`, `ban_user`, `unban_user`, `flag_user`, `clear_user_flag`, `create_prize`, `update_prize`, `archive_prize`, `set_prize_regions`, `reorder_prizes`.
- Adding a tool: add a `readTool`/`writeTool` in `server/mcp/tools/` that calls an existing store function (no SQL that duplicates business rules), set `minRole`, and optionally `target`/`userOf` for the log. Mark anything returning personal data `sensitive: true`. Keep `server/mcp/tools/*` free of auth code; `server/mcp/server.mjs` does the gating, limiting and logging.

## Analytics

First-party and cookieless. `POST /api/t` (`server/traffic.mjs`) is called by `track()` in `src/lib/track.ts` through `navigator.sendBeacon` with a `fetch` keepalive fallback, from `setUpSite()` (every static page and `/me`), the terminal entry and a few event hooks. CSP stays `connect-src 'self'`.

- Collected: page path (at most two segments, no query), referrer host only, `utm_source`/`utm_medium`/`utm_campaign` (lowercase, `[a-z0-9._-]{1,40}`), whether `ref` was present, device class (mobile or desktop from the user agent), country from `cf-ipcountry`, `x-vercel-ip-country`, `x-country-code` or `x-geo-country` when present, logged in yes or no (read from the session cookie server-side), and a daily visitor hash. Client events are `login_started`, `referral_link_copied`, `terminal_command` (command name only), `guide_viewed`, `gallery_viewed`, `shop_region_changed`. Server-recorded events, never trusted from the client: `login_completed`, `hackatime_connected`, `project_created`, `project_shipped`, `order_placed`, `order_limit_hit`, `review_approved_t1`, `review_approved_t2` (via `serverEvent()` in `server.mjs`, `server/app-api.mjs`, `server/admin-api.mjs`).
- Never collected: raw IPs, full user agents, cookies or ids beyond the existing session, query strings other than the utm allowlist, referrer paths, command arguments, Slack IDs or names. The visitor hash is sha256(random salt, IP, user agent) truncated to 16 hex characters; the salt lives only in memory for one UTC day, so hashes cannot be linked across days (a server restart mid-day starts a new salt).
- Filtered: same-origin only, body at most 1 KB, 60 requests per minute per client (the IPv4 address, or the /64 for IPv6, `rateKey` in `server/http.mjs`), bots by user agent (including headless browsers, so test with a real Chrome user agent), `DNT: 1`, `Sec-GPC: 1` (the client also sends nothing when it sees either signal).
- Storage: raw rows in `traffic_events`, aggregated every 10 minutes (and on admin reads) into `traffic_daily` (`day, metric, key, views, visitors`). Raw rows older than 30 days are deleted by the in-process job started with `startTrafficJob()`; daily rows are kept for 2 years. Each day and metric keeps its top 200 keys by views and folds the rest into the key `other` (visitors summed, so an upper bound).
- Admin: `/admin/traffic` (`server/admin-traffic.mjs`, `src/admin/pages/traffic.tsx`) with 24h/7d/30d/all/custom ranges, comparison with the previous period and a CSV per table at `/api/admin/traffic.csv?table=...` (no personal data; reviewers are exported as "reviewer N"). The shell liability panel (`/api/admin/liability`) is also on the overview. MCP read tools: `traffic_summary`, `funnel`, `shell_liability`.
- `npm run seed` adds four weeks of fake traffic (visitor ids starting `UFAKE`), removed by `--clear`. Tests: `node --import ./scripts/load-env.mjs --test tests/traffic.test.mjs`.
- `/privacy` has an Analytics paragraph; keep it in step with this section.

## Chat

- `hc chat` opens a WebSocket to `/api/chat`, handled by `server/chat.mjs` directly in the Node server.
- The server stores nothing. Messages only reach people connected at that moment, except that when `SLACK_SYNC=on` web chat is mirrored into #tty on Slack, which Slack stores.
- Upgrades require a valid session cookie and a same-origin `Origin` header. Limits: 500 connections, 5 tabs per user, 8 messages per 10 s, 300 characters, 4 KB frames.
- All text is passed through `sanitize` (strips control and bidi characters) on the server and again on the client.
- State is in memory, so the app must run as exactly one instance.

## Submissions

- Makers add a project on `/me/projects` and press "Ship for review", which sets its status to `submitted` and locks it until a reviewer responds. Review happens in tty's own admin panel. The maker's identity comes from their Hack Club Auth login; there is no separate submission form.
- Hackatime hours count from `EVENT_START_DATE`.
- Every project form asks "Did you use AI to build this?" (required) and, on yes, how. AI-assisted time counts at one third. The answer is stored in `used_ai` / `ai_usage` and shown on the project card; projects without an answer can't ship.
- Statuses: `building` -> `submitted` (maker ships, two-step confirm) -> `approved`, `rejected` or `changes` (reviewer). `changes` lets the maker edit and ship again; `rejected` is final and read-only. The card shows a reviewer note when the API returns `makerNote` (column `maker_note`).
- Hackatime: makers connect their account from the project form ("Connect Hackatime"). `/api/hackatime/connect` sets the `tty_hackatime_state` cookie (httpOnly, path `/api/hackatime`, 10 minutes) and redirects to Hackatime's `/oauth/authorize` with scopes `profile read` and the redirect `<APP_URL>/api/hackatime/callback` (the request origin in dev). The callback checks the state, exchanges the code, reads `/api/v1/authenticated/me` and refuses the account unless its `slack_id` matches the session's. The token goes into `hackatime_tokens`, sealed with AES-256-GCM under `HACKATIME_TOKEN_KEY` and bound to the Slack ID (in development a key derived from `SESSION_SECRET` is the fallback; rotating the key disconnects everyone). Tokens are never sent to a client or logged; a 401 from Hackatime deletes the token. The callback returns to `next` with `?hackatime=connected|denied|mismatch|expired|failed`, and the page restores the unsaved form from `sessionStorage`.
- The picker lists `/api/v1/authenticated/projects` (archived projects and names over 80 characters dropped, capped at 250). Shipping needs a connected account whenever `HACKATIME_CLIENT_ID` and `HACKATIME_CLIENT_SECRET` are set; without them the picker falls back to typing names.
- Review: `hackatimeHours(slackId, names)` in `server/hackatime.mjs` returns the maker's hours per Hackatime project since `EVENT_START_DATE` using their stored token: `{ connected, projects: [{ name, seconds, tracked }], totalSeconds, since }`, with `connected: false` when the maker hasn't connected. It throws a `HackatimeError` (`not_configured`, `unavailable`) on other failures.
- The old `/submit` URL and everything under it 302 to `/me/projects`.
- Shipping needs a playable link (`demo_url`: a release page, install instructions or a web demo; form label "Playable link") as well as a screenshot, because the Unified push fails without it. Update ships don't check it, since approved projects can't be edited.
- The ship checks (licence, README, pinned commit) are slow, so `/api/projects/status` and `/api/projects/update` pass the `code_url` and `updated_at` they checked and the status UPDATE is conditional on them; a project edited meanwhile gets 409 "the project changed while it was being checked, ship again". The update-ship Hackatime check bypasses the 60 s cache (`hackatimeHours(..., { fresh: true })`).
- The project form also asks for a screenshot: an https link to a still image (`screenshot_url`; GIFs, videos and SVGs are refused). Shipping needs one.

## Unified YSWS push

- On a final (T2) approval the admin code calls `enqueueUnifiedPush(projectId, { client })` from `server/unified.mjs` (pass the transaction's client to enqueue atomically with the decision). It never blocks or fails the approval. `cancelUnifiedPush(projectId)` handles a revoked approval: an unsent push is cancelled; a sent one is flagged for manual cleanup in Airtable.
- The destination is the `YSWS Project Submission` table of the tty ops base `YSWS - TTY` (`appCmuKUDaqyAARhi`, table `tblZyVX6rKDuQZARA`). A human-run Airtable automation forwards rows to Unified. tty never sets `Automation - Submit to Unified YSWS` or any `Automation - ` field, and never writes `Optional - Override Hours Spent Justification`: as a small YSWS it fills the individual `Justification - ` fields and the base's formula combines them.
- Mapping: identity fields from `identityFor` (HCA); `Project Name`, `Code URL`, `Playable URL` (demo URL), `Description`, `Screenshot` (attachment by URL) from the project; `Submitted Hackatime Projects`; `Optional - Override Hours Spent` is the T2 approved hours rounded down to one decimal (the field's precision); `Submitted Hackatime Hours` and the deflation line use the T2 tracked hours; `Justification - Specific Technical Features` and `Justification - Deflation Justification` ("Deflated from X hours to Y hours. reason") come from the T2 review; `Justification - Hackatime Project Name(s) + Date Range(s)` (`name M/D/YYYY-M/D/YYYY, ...`) and `Justification - Submitter Hackatime ID` come from the T2 review when set, else from the maker's Hackatime token (`hackatimeProjectRanges`: first and last heartbeat since `EVENT_START_DATE`); `Justification - Additional Justification` holds the hours summary, the maker's AI declaration, the reviewer's reasoning and a `(tty project id)` note plus the secret `[tty push <record_key>]` marker; age and duplicate overrides come from the T2 review.
- T2 review columns read from `project_reviews` (latest `decision = 'approved'` row whose `stage` is `t2`, `2` or `final`, or any approved row when there is no `stage` column): `approved_hours`, `tracked_hours` (or `claimed_hours`), `deflation_reason`, `justification` (or `hours_justification`, `hours_reasoning`), `technical_notes` (or `technical_features`), and optionally `hackatime_ranges`, `hackatime_user_id`, `duplicate_justification`, `age_justification`, `additional_justification`. Missing table or columns mean "no review" and a readable pre-send error, never a crash.
- Pre-send checks refuse with a readable `last_error` (and status `failed`) when: no T2 review, no or incomplete identity, identity not `verified` or not YSWS eligible, age under 13, over 18 without an age justification, URLs not public http(s), screenshot not a still image (extension check, else a content-type probe through `server/safe-fetch.mjs`: https only, the address is checked inside the connect-time DNS lookup so rebinding can't reach private, loopback, link-local, CGNAT, multicast, IPv4-mapped or unique-local addresses, every redirect hop is re-checked), identity last refreshed from HCA more than 30 days ago, blank or description-copy technical notes, deflation without a reason, no Hackatime ID or ranges, or another approved tty project of the same maker with the same code URL and no duplicate justification. A project that is no longer approved is `cancelled`.
- Worker: one in-process loop (every 30 s and on every enqueue or retry) claims rows with `FOR UPDATE SKIP LOCKED` and a compare-and-set on `claimed_at`; a claim older than 10 minutes is taken over. A stored `airtable_record_id` is PATCHed; otherwise it looks for its own record by the marker before POSTing, so a create whose response was lost is never duplicated. The marker is `[tty push <record_key>]`, where `record_key` is 32 random hex characters stored in `unified_pushes.record_key` before the first POST and never shown to makers, so a maker can't plant another project's marker. Every maker and reviewer string has marker-like text (`(tty project ...)`, `[tty push ...]`) stripped first, and a found record is only PATCHed when its `Code URL` matches and no other push holds that record id. Airtable 429 (Retry-After) and, for GET/PATCH, 5xx are retried inside the request (5 tries); a failed attempt is retried after 1 min, 5 min, 15 min, 1 h, 3 h, then marked `failed`. `retryUnifiedPush(projectId)` resets it.
- `UNIFIED_SYNC=on` turns the worker on; without it, or without the Airtable settings, approvals queue as `pending` with the reason in `last_error`. `UNIFIED_DRY_RUN=on` runs every check and stores the payload as `dry_run` without calling Airtable; once dry run is turned off those rows are sent. The stored `payload` has identity values redacted, and an Airtable error is stored only as a fixed short message (status, Airtable error type, and known field names), never Airtable's own text. Do not turn sync on against the real base without the user's go-ahead.
- Admin API: `unifiedAdminRoutes({ requireAdmin })` returns `GET /api/admin/unified` (config summary and queue) and `POST /api/admin/unified/retry?id=` (same-origin).

## Data

- Signups live in Postgres in the `rsvps` table (`slack_id` primary key, `name`, `sub`, `at`). The table is created on first use. Every login (`hc auth login`) records the signup best-effort (a DB error is logged, never fails the login; a repeat is a no-op) and invites the person to #tty on Slack. `already_in_channel` counts as ok, so a failed invite retries on the next login. The invite result is held in memory for about 2 minutes and returned once by `/api/auth/me` as `slack` plus `channelUrl`, which the terminal prints.
- `server/app-store.mjs` creates its tables on first use in the same database:
  - `projects`: `id` bigserial, `slack_id`, `name`, `description`, `code_url`, `demo_url`, `hackatime_projects` text[], `status` (building, submitted, approved, rejected), `approved_hours`, `used_ai` boolean (null until answered), `ai_usage`, `screenshot_url`, `created_at`, `updated_at`
  - `orders`: `id` bigserial, `slack_id`, `prize` (slug), `prize_name`, `quantity`, `hours` (total shells spent), `rate` (dollars per shell when ordered), `value_cents` (total dollar value), `status` (pending, fulfilled, cancelled, rejected), `created_at`
- `server/rates.mjs` creates `shop_rates` (one row, see Prices and Rates above)
  - `referral_codes`: `code` primary key, `slack_id` unique
  - `referrals`: `referred_slack_id` primary key, `referrer_slack_id`, `at`
- `server/hackatime-store.mjs` creates `hackatime_tokens`: `slack_id` primary key, `hackatime_user_id`, `access_token` and `refresh_token` (encrypted), `expires_at`, `scope`, `connected_at`, `updated_at`
- `server/identity-store.mjs` creates `identities`: `slack_id` primary key, `sealed` (the encrypted details), `complete`, `missing` (labels of missing required fields), `verification_status`, `ysws_eligible`, `updated_at`
- `server/unified-store.mjs` creates `unified_pushes`: `project_id` primary key, `status` (pending, sending, sent, dry_run, failed, cancelled), `attempts`, `last_error`, `airtable_record_id`, `payload` (redacted), `next_attempt_at`, `claimed_at`, `sent_at`, `created_at`, `updated_at`

### Shell adjustments, bans, fulfilment and updates

- `shell_adjustments` (`slack_id`, signed `amount`, required `reason`, `kind` manual/referral_reward/correction, `created_by`, `ref`) is part of the balance: `available = approved + adjustments - spent`, computed only by `balanceWith` in `app-store.mjs` (admin-store reuses it). Grants and deductions go through `adminStore.adjustShells`, under the same advisory lock as orders, and can't leave the balance below zero. Makers see them with the reason on `/me` and `/me/shop`.
- `bans` (`slack_id`, `reason`, `banned_by`, `at`, `lifted_at`) is checked by `isBanned` in `session.mjs` next to `BANNED_SLACK_IDS`, through an in-memory set that `server/bans.mjs` refreshes at most every 3 s. A ban drops the person's role, blocks session, API, login and chat (open sockets close within 5 s). Their projects and orders stay and are flagged `userBanned` in admin. `user_flags` are admin-only notes.
- Referral reward: `app_settings.referral_reward` (shells, `server/settings.mjs`, default 0 = off; embassy has no reward). On a T2 approval, if the referred maker has at least `ACTIVE_REFERRAL_HOURS` approved, the referrer gets one `referral_reward` adjustment keyed by the referred slack id (unique, so repeats do nothing). Skipped for banned users.
- Orders carry an encrypted fulfilment note (`fulfilment_sealed`, AES-GCM with the identity key, bound to the order and maker, `server/sealed.mjs`), a `status_note` (reason for reject/cancel) and the DM result. Only the maker (`listOrders`) and admins read the note. Fulfil, reject (reason required) and cancel DM the maker through `sendMakerDm`; the secret is never put in the DM. Rejected and cancelled orders refund because the balance only counts pending and fulfilled orders.
- Project updates: `POST /api/projects/update` moves an approved project back into T1 with `is_update`, `baseline_hours` (hours already approved) and the maker's `update_note`. The earlier hours stay in the balance during review; T2 approval adds only the reviewed new hours (`approved_hours = baseline + new`) and its tracked hours are capped to Hackatime time since `tracked_baseline`. Rejecting an update returns the project to approved. Makers need 2 new tracked hours (`MIN_UPDATE_HOURS`, as in embassy). The review row stores `previous_hours` and `update_note`, and Unified gets a new record whose justification states it's an update, the earlier hours and what changed; the earlier record is archived in `unified_push_history`.

## Ship checks and the pinned commit

- `server/repo-host.mjs` talks to the GitHub, GitLab and Codeberg public APIs (fixed hosts, size-capped reads, `repoHost.fetch` is replaceable in tests). On ship, `/api/projects/status` requires a public repo on one of them, an open-source licence (host API or a LICENSE/COPYING file at the root) and a README of at least 200 bytes, and refuses with `can't ship yet, it needs ...` naming what is missing. If the host answers definitively the refusal stands; if the API is unavailable the ship goes through and the reviewer gets `NO_PINNED_COMMIT` / `SHIP_CHECKS_SKIPPED` flags. A video is still not a playable link.
- On ship (and update ship) the default-branch head is stored in `projects.pinned_sha/pinned_url/pinned_branch/pinned_at` (null when the API failed) and `repo_check`. The admin review detail shows it linked, flags `NEW_COMMITS_SINCE_SHIP` against the live head, the Unified justification includes the link, and `get_review` returns it. T1 checklist items 15 (open-source licence) and 16 (README written by the maker) are new, so `CHECKLIST_SIZE` is 16.

## Queue: fast pass and honest waits

- `server/queue-config.mjs` holds `FAST_PASS_HOURS` (10) and the queue order. Projects whose `claimed_hours` (Hackatime hours at ship, null when unknown) reach it sort first in the T1 and T2 queues and show a "fast pass" badge. It is free and not purchasable.
- `adminStore.queueStatus` computes each in-review project's position and an estimated wait (reviews ahead times the median gap between a reviewer's consecutive decisions over 7 days, 15 minutes with fewer than 5 samples). `/api/projects` returns it with `queue.busy` (25 or more in review), shown on /me/projects and in `hc projects`.

## Challenges

- The `challenges` table (slug, title, description, multiplier, starts_at, ends_at, active) is managed on the admin Challenges page and by the MCP tools `list_challenges`, `create_challenge`, `update_challenge`. `/api/challenges` lists the running ones; the landing page shows one line while a challenge runs.
- A maker picks one running challenge on the project form (`challenge_slug`). At ship, `challenge_multiplier` is snapshotted only if the challenge is running; ending is never extended automatically. Only hours tracked inside the challenge window (challenge start to the earlier of its end and the ship time) earn it. `hackatimeWindowSeconds` asks Hackatime for the project hours with `start_date` and `end_date` and review evidence carries it as `challengeSeconds`; the T2 form prefills "Challenge hours" from it (empty when Hackatime can't answer) and the reviewer can edit it, but the server caps the value at the windowed Hackatime hours from the review evidence (cached, fetched if missing); the reviewer's value is used uncapped only when Hackatime can't answer, and the review's `admin_log` entry then carries `challengeUncapped: true`. At T2 approval the extra shells, min(challenge hours, approved hours) times (multiplier - 1), are a separate `shell_adjustments` row of kind `challenge`, reverted with the approval. A T2 approval without `challengeHours` (older MCP callers) grants no bonus; `setProjectStatus` clears the multiplier on an update, like `shipUpdate`. The approval DM mentions the bonus. `approved_hours` and Unified always carry the real hours.

## hc ideas

- `hc ideas` (lazy command) prints 8 random ideas from `dist/ideas.json`, which `scripts/client-build.mjs` extracts from `guides/ideas.mdx`, and points to `hc guide ideas`.

## Environment

| Variable | Purpose |
| --- | --- |
| `HCA_CLIENT_ID`, `HCA_CLIENT_SECRET` | Hack Club Auth app |
| `SESSION_SECRET` | session signing key, at least 32 characters; also the root for derived keys below |
| `IDENTITY_ENCRYPTION_KEY` | base64, 32 bytes (`openssl rand -base64 32`); encrypts stored identities, required in production |
| `HACKATIME_TOKEN_KEY` | base64, 32 bytes; encrypts stored Hackatime tokens; required in production when Hackatime is configured, outside production falls back to a key derived from `SESSION_SECRET` |
| `APP_URL` | public origin; required in production (the server refuses to start without it) and the only origin used for the OAuth redirect URI; also the origin for referral links and, at build time, for absolute URLs in the landing og image, JSON-LD and agent files |
| `BANNED_SLACK_IDS` | comma-separated Slack IDs refused at login, session read and chat |
| `DEV_USER` | dev only: `name` or `U123ABC:name`. Requests without a session act as this user (Slack ID `UDEVUSER` unless given), so the account pages, API and chat work locally without Hack Club Auth. Ignored (with a warning at startup) unless `NODE_ENV` is unset or `development`, and only applied to loopback requests to localhost; still subject to `BANNED_SLACK_IDS`; logging out can't end it |
| `DATABASE_URL` | Postgres for signups, projects, orders and referrals |
| `SLACK_BOT_TOKEN`, `SLACK_CHANNEL_ID` | bot that invites people to #tty and DMs makers their review result. Scopes: `channels:manage` (`groups:write` for a private channel) to invite, `im:write` to open the DM and `chat:write` to send it. The bot must be a member of the channel |
| `SLACK_API_URL` | optional, defaults to https://slack.com/api; point it at a local stub to test review DMs |
| `ADMIN_SLACK_IDS` | comma-separated Slack IDs that are always admins (owners). They can't be changed in the Team page; everyone else gets a role from there. The server refuses to start in production when an entry isn't a Slack user ID |
| `SLACK_OUTBOUND` | `on` lets tty send real Slack messages outside production: the ship announcement to #tty (`announceShip`) and maker DMs for review and order decisions (`sendMakerDm`). Both ask `slackOutboundAllowed()` in `server/slack-outbound.mjs`, which is true in production, with `SLACK_OUTBOUND=on`, or when `SLACK_API_URL` points at a stub. Otherwise dev skips: the announcement is logged in `admin_log` as skipped, and the DM result is stored as `skipped` with the detail `skipped (dev)` on the review or order. Not covered, by design: the channel invite on login and the `SLACK_SYNC` bridge. The referral reward DMs the referrer through `sendMakerDm`, best effort. Any new outbound Slack call must use the helper |
| `SLACK_SYNC`, `SLACK_APP_TOKEN` | Slack bridge, off unless `SLACK_SYNC=on` |
| `EVENT_START_DATE` | `YYYY-MM-DD`, when Hackatime hours start counting. Required in production when Hackatime is configured: the server refuses to start without a valid date, and the Hackatime hour calls refuse with `not_configured`. In development a missing date warns once and counts all-time hours |
| `HOST` | listen address; defaults to `127.0.0.1` outside production and all interfaces in production |
| `HACKATIME_CLIENT_ID`, `HACKATIME_CLIENT_SECRET` | tty's Hackatime OAuth app (confidential, scopes `profile read`, redirect `<APP_URL>/api/hackatime/callback`). Optional locally: without them the picker takes typed names and shipping doesn't need Hackatime |
| `HACKATIME_URL` | optional, defaults to https://hackatime.hackclub.com; point it at a local stub to test the OAuth flow |
| `HCA_SCOPES` | optional override of the Hack Club Auth scopes (space separated) |
| `GITHUB_TOKEN` | optional but needed at launch scale: a fine-grained token with no permissions (public repos only) for the ship checks and review evidence. Without it GitHub allows 60 calls per hour per IP, and ship checks fall back to reviewer flags |
| `UNIFIED_SYNC`, `UNIFIED_DRY_RUN` | Unified push worker, off unless `UNIFIED_SYNC=on` (the worker loop returns before any Airtable call otherwise, in dev and production alike); `UNIFIED_DRY_RUN=on` validates and records payloads without calling Airtable |
| `UNIFIED_AIRTABLE_API_KEY` | Airtable token with data read/write on the tty ops base (schema read is only needed to check field names) |
| `UNIFIED_AIRTABLE_BASE_ID`, `UNIFIED_SUBMISSIONS_TABLE_ID` | no defaults, set on purpose: `appCmuKUDaqyAARhi` and `tblZyVX6rKDuQZARA` (`YSWS Project Submission`) |
| `AIRTABLE_API_URL` | optional, defaults to https://api.airtable.com; point it at a local stub to test the push |
| `HCA_URL`, `CACHET_URL` | optional, default to https://auth.hackclub.com and https://cachet.dunkirk.sh; point them at local stubs for end-to-end tests only |
| `REPO_HOST_TEST_URL` | optional, test only, ignored in production; `GITHUB_TOKEN` is only sent to https://api.github.com itself, never to this URL; sends GitHub, GitLab and Codeberg API calls to `<url>/github/...`, `<url>/gitlab/...`, `<url>/codeberg/...` |

`npm run doctor` (`scripts/doctor.mjs`, logic in `server/env-check.mjs`) prints every variable grouped by feature as set, missing or invalid with what breaks, never the values, and tests `DATABASE_URL` with a 2 s connection. The dev server prints a short summary at startup; in production it refuses to start when a security-relevant variable (`securityConfigProblems()` in `server/keys.mjs`, `APP_URL`, `DEV_USER`, malformed keys or Slack ID lists) is missing or invalid. The admin System page shows the same table to admins.

In dev, `server.mjs` builds the client into `.dist-next/` (`TTY_DIST_DIR` for `scripts/client-build.mjs`) and swaps it into `dist/` only when the build succeeds. A failed startup build is logged and the server keeps serving the last good `dist/` (or a plain "build failed, see terminal" page); the next change under `src/`, `scripts/`, `public/`, `tuis/` or `guides/` retries. Production still builds in place and fails hard.

Local values go in `.env.local` (never committed). `.env.example` documents them.

## Deployment

- Production is at https://tty.hackclub.com (also https://tty.dino.icu), deployed from github.com/hackclub/tty.
- It is built by Railpack with the defaults: `npm install`, `npm run build`, `npm start`. Node is pinned by `.node-version` (24) and `package.json` `engines` requires Node 22 or newer. There is no Orchard health check configured. Do not push unless the user asks.
- Postgres is a managed database, reached through `DATABASE_URL`. Env vars and secrets are set on the deployment.
- The deployment runs one replica with the `recreate` strategy, because chat state is in memory.

## Conventions

- No code comments anywhere. Code should explain itself through naming and structure.
- Terminal output must read like a real CLI (git, gh, npm), not a decorated chatbot:
  - ASCII only. No `•`, `·`, `✓`, `✗`, `→`, `…`, emoji or braille spinners. Use `...`, commas, `-->` / `<--`, and `|/-\` for spinners. The only exception is the `▀▄` half-blocks that draw images.
  - Lowercase, short and factual. Errors go through `error()` (`error: ...`), warnings through `warning()`.
  - No exclamation marks, no cheerleading.
- Write "Hack Club" with exactly that capitalization.
- Keep the terminal page free of UI chrome. New terminal features belong inside it as commands.
- Prefer editing existing files. Keep features in `src/lib/features/`, one file per command.
- Server-side code shared with `server/` must be plain `.mjs` (with a `.d.mts` declaration where TypeScript imports it), since `server.mjs` runs on Node without a build step.
