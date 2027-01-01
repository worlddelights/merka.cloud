import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ipcEndpointPath, loadOrCreateIpcConfiguration } from "./ipc-key";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) =>
      rm(path, { recursive: true, force: true }),
    ),
  );
});

describe("IPC configuration", () => {
  test("generates one per-user key and endpoint and persists them across service starts", async () => {
    const root = await mkdtemp(join(tmpdir(), "merka-ipc-config-"));
    temporaryDirectories.push(root);
    const servicesDirectory = join(root, "services");

    const first = await loadOrCreateIpcConfiguration(servicesDirectory);
    const second = await loadOrCreateIpcConfiguration(servicesDirectory);
    expect(second.key.equals(first.key)).toBe(true);
    expect(second.endpointId).toBe(first.endpointId);
    expect(ipcEndpointPath(servicesDirectory, first.endpointId)).toContain(first.endpointId);

    const state = JSON.parse(
      await readFile(join(servicesDirectory, "state.json"), "utf8"),
    ) as { format: string; ipc: { key: string; endpointId: string; version: number } };
    expect(state).toMatchObject({
      format: "merka.services-state.v1",
      ipc: { version: 1, endpointId: first.endpointId },
    });
    expect(state.ipc.key).not.toContain("=");
    if (process.platform !== "win32") {
      expect((await stat(join(servicesDirectory, "state.json"))).mode & 0o777).toBe(0o600);
    }
  });
});
