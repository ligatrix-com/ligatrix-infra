// Container healthcheck: exits 0 when /healthz answers 200 within two seconds.
// Runs inside the image, so it uses Node.js rather than curl or wget, which the
// runtime image does not carry.

import { request } from "node:http";

const port = Number(process.env.PORT ?? 3000);
const req = request({ host: "127.0.0.1", port, path: "/healthz", timeout: 2000 }, (res) => {
  res.resume();
  process.exit(res.statusCode === 200 ? 0 : 1);
});
req.on("timeout", () => req.destroy());
req.on("error", () => process.exit(1));
req.end();
