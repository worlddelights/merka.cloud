import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ipcEndpointPath } from "./ipc-key";
import { startIpcServer } from "./ipc-server";

const temporaryDirectories: string[] = [];

async function createTemporaryServicesDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "merka-ipc-"));
  temporaryDirectories.push(directory);
  return directory;
}

async function sendMessage(endpoint: string, message: unknown): Promise<string> {
  return await new Promise((resolve, reject) => {
    const socket = createConnection(endpoint);
    let response = "";
    socket.setEncoding("utf8");
    socket.on("connect", () => {
      socket.end(`${JSON.stringify(message)}\n`);
    });
    socket.on("data", (chunk) => {
      response += chunk;
    });
    socket.on("end", () => resolve(response.trim()));
    socket.on("error", reject);
  });
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) =>
      rm(path, { recursive: true, force: true }),
    ),
  );
});

describe("agent-core local IPC", () => {
  test("issues a bootstrap token only after authenticating the persisted key", async () => {
    const servicesDirectory = await createTemporaryServicesDirectory();
    const endpoint = ipcEndpointPath(servicesDirectory, randomUUID());
    const key = randomBytes(32);
    let issued = 0;
    const server = await startIpcServer(endpoint, key, () => {
      issued += 1;
      return randomBytes(32).toString("base64url");
    });
    try {
      const denied = JSON.parse(
        await sendMessage(endpoint, {
          type: "workspace.bootstrap",
          version: 1,
          key: randomBytes(32).toString("base64url"),
        }),
      ) as { error: string };
      expect(denied).toEqual({ error: "unauthorized" });
      expect(issued).toBe(0);

      const allowed = JSON.parse(
        await sendMessage(endpoint, {
          type: "workspace.bootstrap",
          version: 1,
          key: key.toString("base64url"),
        }),
      ) as { token: string };
      expect(allowed.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(issued).toBe(1);
    } finally {
      await server.close();
    }
  });
});
