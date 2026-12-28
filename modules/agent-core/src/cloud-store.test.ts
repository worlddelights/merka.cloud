import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  CloudAlreadyExistsError,
  CloudStateError,
  CloudStore,
} from "./cloud-store";

const temporaryHomes: string[] = [];

async function createStore(): Promise<CloudStore> {
  const temporaryHome = await mkdtemp(join(tmpdir(), "merka-cloud-store-"));
  temporaryHomes.push(temporaryHome);
  const store = new CloudStore(join(temporaryHome, "merka"), {
    now: () => 1_700_000_000,
    username: "test-user",
  });
  await store.initialize();
  return store;
}

afterEach(async () => {
  await Promise.all(
    temporaryHomes.splice(0).map((path) =>
      rm(path, { recursive: true, force: true }),
    ),
  );
});

describe("CloudStore", () => {
  test("creates a verified cloud, returns a cached summary, and reloads it after restart", async () => {
    const store = await createStore();
    expect(store.getState().state).toBe("not_configured");

    const created = await store.create("family-home");
    expect(created).toMatchObject({
      state: "configured",
      cloud: {
        id: "family-home",
        createdAt: new Date(1_700_000_000_000).toISOString(),
        membership: "authority",
        directoryRegistration: "not_registered",
      },
    });

    const root = temporaryHomes.at(-1)!;
    const cloudPath = join(root, "merka", "clouds", "family-home");
    const files = await readdir(cloudPath);
    expect(files.sort()).toEqual([
      "cloud.json",
      "node.key",
      "owner.key",
      "profile-associations",
      "topology.json",
    ]);
    expect(JSON.parse(await readFile(join(cloudPath, "cloud.json"), "utf8"))).toMatchObject({
      format: "merka.cloud.cose.v1",
      recordType: "merka.cloud.genesis.v1",
    });

    if (process.platform !== "win32") {
      expect((await stat(cloudPath)).mode & 0o777).toBe(0o700);
      expect((await stat(join(cloudPath, "owner.key"))).mode & 0o777).toBe(0o600);
      expect((await stat(join(cloudPath, "topology.json"))).mode & 0o777).toBe(0o600);
    }

    const restarted = new CloudStore(join(root, "merka"), {
      now: () => 1_700_000_001,
      username: "test-user",
    });
    await restarted.initialize();
    expect(restarted.getState()).toMatchObject({
      state: "configured",
      cloud: { id: "family-home" },
    });
  });

  test("rejects invalid IDs before creating cloud files", async () => {
    const store = await createStore();
    await expect(store.create("bad name")).rejects.toThrow(
      "Use only lowercase letters, numbers, and hyphens.",
    );
    expect(store.getState().state).toBe("not_configured");
  });

  test("allows only one successful concurrent create and rejects later creates", async () => {
    const store = await createStore();
    const results = await Promise.allSettled([
      store.create("family-home"),
      store.create("another-home"),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected?.status === "rejected" && rejected.reason).toBeInstanceOf(
      CloudAlreadyExistsError,
    );
  });

  test("fails closed when persisted signatures or keys are corrupted", async () => {
    const store = await createStore();
    await store.create("family-home");
    const root = temporaryHomes.at(-1)!;
    await Bun.write(
      join(root, "merka", "clouds", "family-home", "topology.json"),
      JSON.stringify({ format: "merka.cloud.cose.v1", recordType: "merka.cloud.topology.v1", coseSign1: "AA" }),
    );

    const restarted = new CloudStore(join(root, "merka"), {
      username: "test-user",
    });
    await restarted.initialize();
    expect(() => restarted.getState()).toThrow(CloudStateError);
  });

  test("does not activate a cloud when local identity is invalid", async () => {
    const store = await createStore();
    const root = temporaryHomes.at(-1)!;
    await Bun.write(join(root, "merka", "profiles", "local-identity.json"), "{}");

    await expect(store.create("family-home")).rejects.toThrow(CloudStateError);
    expect(await readdir(join(root, "merka", "clouds"))).toEqual([]);
  });
});
