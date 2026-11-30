import { createApp } from "./app.mjs";

const { server, config } = await createApp();
server.listen(config.port, config.host, () => {
  console.log(`Giveaway server listening on http://${config.host}:${config.port}`);
});
