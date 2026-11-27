# Giveaway

Separate giveaway application for the December gift selection and January main gift.

The application is intentionally independent from the `advents` project. It will
have its own Git repository, server process, database and deployment configuration.

Planned areas:

- `public/` — recipient-facing page;
- `admin/` — administrator interface;
- `content/` — tracked gift catalog, source images and non-secret metadata;
- `public/images/` — images referenced by the catalog;
- `server/` — API, authentication and server-side time checks;
- `migrations/` — SQLite schema changes;
- `scripts/` — code generation, backups and deployment helpers;
- `tests/` — unit and browser tests.

The server will use `Europe/Moscow` for the season schedule and keep the SQLite
database outside the Git working tree in production.

Copy `.env.example` to a server-only environment file and replace every
placeholder before enabling the production service.

For local development, from this directory run `npm start` and open
`http://127.0.0.1:4175/`. The development passwords are `recipient-dev` for the
recipient page and `admin-dev` for `/admin`; set `GIVEAWAY_*` environment variables
before using the service outside local development. `npm run check` validates the
catalog and JavaScript, while `npm test` exercises selection, duplicate prevention
and code redemption.

`npm run generate:codes` creates missing six-digit gift and main-gift codes in the
ignored `data/generated-codes.txt` file. They are entered as `123 456` or
`123456`; keep the generated file private and never commit it. The admin screen
can rotate all unused codes before the first physical delivery.

The admin screen can generate a code sheet, print it, and track each selected
gift's delivery and activation separately. Statuses refresh automatically while
the page is open. There is one manual selection flow; random selection,
delivery batches and CSV export are intentionally not part of the application.

The recipient page includes today's selection and a list of gifts awaiting
redemption. Today's card offers gift selection, then shows the clue until the
code is redeemed, and the gift's title, description and image afterwards.
At startup, previously redeemed codes repair any incomplete selection status
left by older application versions.

Run `npm run backup:db` from a scheduled server task. It creates a consistent
SQLite backup next to the configured database or in `GIVEAWAY_BACKUP_DIR`.

Fill the catalog in `content/gifts.json`. Each item needs a unique `number` from
1 to 31, an admin-facing `title`, a short `clueTitle`, a non-revealing `clueText`
and an image path relative to the project root. Images remain in `content/`
and are served through the authenticated API after redemption. Do not put
redemption codes or passwords in this file. Codes are generated separately;
the private database stores their hashes for validation and their values for
viewing in the admin screen. Keep database backups private as well.

