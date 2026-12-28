import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAgentCoreHandler } from "./app";
import { CloudStore } from "./cloud-store";
import { WorkspaceSessions } from "./sessions";

const temporaryHomes: string[] = [];
const bootstrapOrigin = "tauri://localhost";

async function createTestServer(): Promise<{
  origin: string;
  server: ReturnType<typeof Bun.serve>;
  sessions: WorkspaceSessions;
}> {
  const temporaryHome = await mkdtemp(join(tmpdir(), "merka-agent-api-"));
  temporaryHomes.push(temporaryHome);
  const store = new CloudStore(join(temporaryHome, "merka"), {
    now: () => 1_700_000_000,
    username: "test-user",
  });
  await store.initialize();
  const sessions = new WorkspaceSessions();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: createAgentCoreHandler({
      store,
      sessions,
      allowedBootstrapOrigins: [bootstrapOrigin],
    }),
  });
  return { origin: `http://127.0.0.1:${server.port}`, server, sessions };
}

afterEach(async () => {
  await Promise.all(
    temporaryHomes.splice(0).map((path) =>
      rm(path, { recursive: true, force: true }),
    ),
  );
});

describe("agent-core HTTP API", () => {
  test("creates a cloud through real HTTP requests after one-use session bootstrap", async () => {
    const { origin, server, sessions } = await createTestServer();
    try {
      const token = sessions.issueBootstrapToken();
      const exchange = await fetch(`${origin}/api/session/exchange`, {
        method: "POST",
        redirect: "manual",
        headers: {
          origin: bootstrapOrigin,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ token }),
      });
      expect(exchange.status).toBe(303);
      const cookie = exchange.headers.get("set-cookie")?.split(";")[0];
      expect(cookie).toMatch(/^merka_session=[A-Za-z0-9_-]{43}$/);

      const before = await fetch(`${origin}/api/cloud`, {
        headers: { cookie: cookie!, origin },
      });
      expect(before.status).toBe(200);
      expect(await before.json()).toMatchObject({
        state: "not_configured",
        reason: "not_created",
        cloud: null,
      });

      const created = await fetch(`${origin}/api/cloud`, {
        method: "POST",
        headers: {
          cookie: cookie!,
          origin,
          "content-type": "application/json",
        },
        body: JSON.stringify({ cloudId: "family-home" }),
      });
      expect(created.status).toBe(201);
      expect(await created.json()).toMatchObject({
        state: "configured",
        cloud: { id: "family-home", membership: "authority" },
      });

      const duplicate = await fetch(`${origin}/api/cloud`, {
        method: "POST",
        headers: {
          cookie: cookie!,
          origin,
          "content-type": "application/json",
        },
        body: JSON.stringify({ cloudId: "another-home" }),
      });
      expect(duplicate.status).toBe(409);
      expect(await duplicate.json()).toMatchObject({
        error: { code: "CLOUD_ALREADY_EXISTS" },
      });
    } finally {
      await server.stop(true);
    }
  });

  test("requires a session and same-origin requests for cloud routes", async () => {
    const { origin, server, sessions } = await createTestServer();
    try {
      const unauthorized = await fetch(`${origin}/api/cloud`);
      expect(unauthorized.status).toBe(401);

      const token = sessions.issueBootstrapToken();
      const exchange = await fetch(`${origin}/api/session/exchange`, {
        method: "POST",
        redirect: "manual",
        headers: {
          origin: bootstrapOrigin,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ token }),
      });
      const cookie = exchange.headers.get("set-cookie")?.split(";")[0];
      const crossOrigin = await fetch(`${origin}/api/cloud`, {
        headers: { cookie: cookie!, origin: "https://attacker.example" },
      });
      expect(crossOrigin.status).toBe(403);

      const reusedToken = await fetch(`${origin}/api/session/exchange`, {
        method: "POST",
        redirect: "manual",
        headers: {
          origin: bootstrapOrigin,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ token }),
      });
      expect(reusedToken.status).toBe(401);
    } finally {
      await server.stop(true);
    }
  });

  test("rejects invalid, extra, and malformed create request fields", async () => {
    const { origin, server, sessions } = await createTestServer();
    try {
      const token = sessions.issueBootstrapToken();
      const exchange = await fetch(`${origin}/api/session/exchange`, {
        method: "POST",
        redirect: "manual",
        headers: {
          origin: bootstrapOrigin,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ token }),
      });
      const cookie = exchange.headers.get("set-cookie")?.split(";")[0];
      for (const body of [
        JSON.stringify({ cloudId: "bad name" }),
        JSON.stringify({ cloudId: "family-home", authorityKey: "not-accepted" }),
        "{",
      ]) {
        const response = await fetch(`${origin}/api/cloud`, {
          method: "POST",
          headers: {
            cookie: cookie!,
            origin,
            "content-type": "application/json",
          },
          body,
        });
        expect(response.status).toBe(400);
      }
    } finally {
      await server.stop(true);
    }
  });
});
