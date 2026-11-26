# Giveaway

Separate giveaway application for the December gift selection and January main gift.

The application is intentionally independent from the `advents` project. It will
have its own Git repository, server process, database and deployment configuration.

Planned areas:

- `public/` — recipient-facing page;
- `admin/` — administrator interface;
- `server/` — API, authentication and server-side time checks;
- `migrations/` — SQLite schema changes;
- `scripts/` — code generation, backups and deployment helpers;
- `tests/` — unit and browser tests.

The server will use `Europe/Moscow` for the season schedule and keep the SQLite
database outside the Git working tree in production.

