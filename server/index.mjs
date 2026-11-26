import { createApp } from "./app.mjs";

const { server, config } = await createApp();
server.listen(config.port, "127.0.0.1", () => {
  console.log(`Giveaway server listening on http://127.0.0.1:${config.port}`);
});
