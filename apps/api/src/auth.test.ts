import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { afterAll, beforeAll, expect, test } from "vitest";
import { verifyOwner } from "./auth.js";

let server: Server;
let env: NodeJS.ProcessEnv;
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url !== "/auth/v1/user" || req.headers.apikey !== "test-publishable-key") {
      res.writeHead(404).end();
      return;
    }
    const token = req.headers.authorization;
    const subject = token === "Bearer alice-token" || token === "Bearer alice-refreshed-token"
      ? "alice-subject" : token === "Bearer bob-token" ? "bob-subject" : undefined;
    if (!subject) {
      res.writeHead(401).end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ id: subject }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Invalid test endpoint");
  env = {
    BINDU_AUTH_MODE: "development",
    NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${address.port}`,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test-publishable-key",
  };
});
afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

test("verified Supabase subject maps to the same owner across refreshed tokens", async () => {
  const first = await verifyOwner("Bearer alice-token", env);
  expect(first).toMatch(/^[a-f0-9]{64}$/);
  expect(await verifyOwner("Bearer alice-refreshed-token", env)).toBe(first);
  expect(await verifyOwner("Bearer bob-token", env)).not.toBe(first);
});

test("fixture identity is rejected outside fixture mode and malformed tokens are denied", async () => {
  expect(await verifyOwner("Bearer fixture-alice", env)).toBeNull();
  expect(await verifyOwner("Bearer fixture-alice", { ...env, BINDU_AUTH_MODE: "oauth" })).toBeNull();
  expect(await verifyOwner("Bearer invalid-token", env)).toBeNull();
  expect(await verifyOwner("invalid-token", env)).toBeNull();
  expect(await verifyOwner(null, env)).toBeNull();
});
