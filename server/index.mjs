import { createApp } from "./app.mjs";

const { server, db, config } = await createApp();
server.listen(config.port, config.host, () => {
  console.log(`Giveaway server listening on http://${config.host}:${config.port}`);
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => {
    server.close(() => { db.close(); process.exit(0); });
    server.closeIdleConnections();
  });
}
