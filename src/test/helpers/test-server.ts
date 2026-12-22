import http from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../../../server/server.js";
import { getApiBaseUrl, setApiBaseUrl } from "../../lib/api";

export interface TestServerHandle {
  baseUrl: string;
  runAsync: (sql: string, params?: unknown[]) => Promise<unknown>;
  allAsync: (sql: string, params?: unknown[]) => Promise<unknown[]>;
  getAsync: (sql: string, params?: unknown[]) => Promise<unknown>;
  close: () => Promise<void>;
}

/**
 * Starts an isolated Express + SQLite (:memory:) server and points `src/lib/api.ts` at it.
 * Restores the previous API base URL on `close()`.
 */
export async function startTestServer(dbPath = ":memory:"): Promise<TestServerHandle> {
  const prevUrl = getApiBaseUrl();
  const instance = createApp({ dbPath, silent: true });
  await instance.initDatabase();

  const server = http.createServer(instance.app);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  setApiBaseUrl(baseUrl);

  return {
    baseUrl,
    runAsync: instance.runAsync,
    allAsync: instance.allAsync,
    getAsync: instance.getAsync,
    async close() {
      setApiBaseUrl(prevUrl);
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      await instance.closeDatabase();
    },
  };
}
