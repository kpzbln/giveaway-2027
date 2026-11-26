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

The admin screen can also generate a one-time code sheet, print it, select
unredeemed gifts into a delivery batch and track `selected`, `packed` and
`delivered` states. These actions are recorded in the SQLite audit log.

Run `npm run backup:db` from a scheduled server task. It creates a consistent
SQLite backup next to the configured database or in `GIVEAWAY_BACKUP_DIR`.

Fill the catalog in `content/gifts.json`. Each item needs a unique `number` from
1 to 31, an admin-facing `title`, a short `clueTitle`, a non-revealing `clueText`
and an image path relative to the project root. The current source images can
stay in `content/`; the build step can later optimize or copy them into
`public/images/`. Do not put redemption codes or passwords in this file; codes
will be generated separately and stored as hashes by the server.

