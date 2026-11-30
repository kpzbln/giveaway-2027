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
- `scripts/` — code generation, backups and deployment helpers;
- `tests/` — unit and browser tests.

The server will use `Europe/Moscow` for the season schedule and keep the SQLite
database outside the Git working tree in production.

Copy `.env.example` to a server-only environment file and replace every
placeholder before enabling the production service.

For local development, from this directory run `npm start` and open
`http://localhost:4175/`. The server listens on all local network interfaces by
default, so a phone on the same Wi-Fi can open `http://<computer-ip>:4175/`.
Find the computer's address with `ipconfig` on Windows or `ip addr` on Linux.
If the phone cannot connect, allow Node.js (or TCP port 4175) through the private
network firewall. Set `GIVEAWAY_HOST=127.0.0.1` when the server must be local-only.
The development passwords are `recipient-dev` for the recipient page and
`admin-dev` for `/admin`; set `GIVEAWAY_*` environment variables before using the
service outside local development. `npm run check` validates the catalog and
JavaScript, while `npm test` exercises selection, duplicate prevention and code
redemption.

Gift codes are stored with the catalog in `content/gifts.json`. The optional
`npm run generate:codes` command creates only the separate main-gift code in the
ignored `data/generated-codes.txt` file. It can be entered as `123 456` or
`123456`.

The admin screen can generate the main-gift code sheet, print it, and track each
selected gift's delivery and activation separately. Statuses refresh automatically while
the page is open. There is one manual selection flow; random selection,
delivery batches and CSV export are intentionally not part of the application.

The recipient page includes today's selection and a list of gifts awaiting
redemption. Today's card offers gift selection, then shows the clue until the
code is redeemed, and the gift's title, description and image afterwards.

Run `npm run backup:db` from a scheduled server task. It creates a consistent
SQLite backup next to the configured database or in `GIVEAWAY_BACKUP_DIR`.

Fill the catalog in `content/gifts.json`. Each item needs a unique `number` from
1 to 31, a six-digit `code`, an admin-facing `title`, a short `clueTitle`, a
non-revealing `clueText` and an image path relative to the project root. Images
remain in `content/` and are served through the authenticated API after
redemption. The SQLite database stores only mutable selection, delivery and
activation state; keep database backups private.

