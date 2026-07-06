import net from "node:net";

/**
 * Fast TCP reachability probe — used only to let the BullMQ-dependent test
 * suites skip themselves gracefully (instead of hanging on ioredis's
 * indefinite reconnect-retry loop) when no Redis is running locally. CI
 * always provides a redis service container (see .github/workflows/ci.yml),
 * so this only ever short-circuits local `npm test` runs without
 * `docker compose -f docker-compose.dev.yml up -d redis`.
 */
export function isRedisReachable(redisUrl: string, timeoutMs = 1000): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const url = new URL(redisUrl);
    const socket = net.connect({ host: url.hostname, port: Number(url.port) || 6379 });

    const finish = (result: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}
