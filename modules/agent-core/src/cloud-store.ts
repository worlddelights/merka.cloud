import { randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import { chmod, lstat, mkdir, open, readFile, readdir, rename, rm } from "node:fs/promises";
import {
  cloudIdValidationMessage,
} from "@merka/core";
import {
  makeGenesis,
  verifyGenesisEnvelope,
  verifyPrivateKeyMatches,
  verifyProfileAssociationEnvelope,
  verifyTopologyEnvelope,
  type GeneratedCloud,
  type SignedEnvelope,
} from "./genesis";

const MAX_JSON_FILE_BYTES = 65_536;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STAGING_NAME = /^\.cloud-create-[0-9a-f-]{36}$/;

export interface CloudSummary {
  id: string;
  createdAt: string;
  membership: "authority";
  directoryRegistration: "not_registered";
}

export type CloudStateResponse =
  | {
      state: "not_configured";
      reason: "not_created";
      observedAt: string;
      cloud: null;
    }
  | {
      state: "configured";
      reason: null;
      observedAt: string;
      cloud: CloudSummary;
    };

export class CloudAlreadyExistsError extends Error {
  constructor() {
    super("A cloud is already configured or being created.");
    this.name = "CloudAlreadyExistsError";
  }
}

export class CloudStateError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "CloudStateError";
  }
}

interface LocalIdentity {
  format: "merka.local-identity.v1";
  osProfileId: string;
}

interface StoreOptions {
  now?: () => number;
  username?: string;
}

export class CloudStore {
  private readonly cloudsPath: string;
  private readonly profilesPath: string;
  private readonly now: () => number;
  private readonly username: string;
  private cloud: CloudSummary | null = null;
  private initialized = false;
  private failure: Error | null = null;
  private creating = false;

  constructor(
    private readonly merkaHome: string,
    options: StoreOptions = {},
  ) {
    this.cloudsPath = join(merkaHome, "clouds");
    this.profilesPath = join(merkaHome, "profiles");
    this.now = options.now ?? (() => Math.floor(Date.now() / 1000));
    this.username = options.username ?? userInfo().username;
  }

  async initialize(): Promise<void> {
    try {
      await ensurePrivateDirectory(this.merkaHome);
      await ensurePrivateDirectory(this.cloudsPath);
      await ensurePrivateDirectory(this.profilesPath);
      await this.removeInterruptedStagingDirectories();
      const entries = await readdir(this.cloudsPath, { withFileTypes: true });
      const cloudEntries = entries.filter((entry) => entry.name !== ".DS_Store");
      if (cloudEntries.length > 1) {
        throw new CloudStateError("More than one local cloud directory exists.");
      }
      if (cloudEntries.length === 0) {
        this.cloud = null;
      } else {
        const entry = cloudEntries[0];
        if (!entry.isDirectory() || cloudIdValidationMessage(entry.name) !== null) {
          throw new CloudStateError("The local cloud directory has an invalid name or type.");
        }
        const identity = await this.readLocalIdentity();
        this.cloud = await this.readAndVerifyCloud(join(this.cloudsPath, entry.name), entry.name, identity);
      }
      this.initialized = true;
      this.failure = null;
    } catch (error) {
      this.initialized = true;
      this.failure =
        error instanceof Error
          ? error
          : new CloudStateError("Could not inspect local cloud state.", { cause: error });
    }
  }

  getState(): CloudStateResponse {
    this.assertReady();
    const observedAt = new Date().toISOString();
    if (!this.cloud) {
      return {
        state: "not_configured",
        reason: "not_created",
        observedAt,
        cloud: null,
      };
    }
    return {
      state: "configured",
      reason: null,
      observedAt,
      cloud: { ...this.cloud },
    };
  }

  async create(cloudId: string): Promise<CloudStateResponse> {
    this.assertReady();
    const validationMessage = cloudIdValidationMessage(cloudId);
    if (validationMessage) {
      throw new TypeError(validationMessage);
    }
    if (this.cloud || this.creating) {
      throw new CloudAlreadyExistsError();
    }

    this.creating = true;
    let stagingPath: string | undefined;
    let committed = false;
    try {
      const existing = await readdir(this.cloudsPath, { withFileTypes: true });
      if (existing.some((entry) => entry.name !== ".DS_Store")) {
        throw new CloudAlreadyExistsError();
      }
      const identity = await this.ensureLocalIdentity();
      const now = this.now();
      const generated = makeGenesis(
        cloudId,
        now,
        this.username,
        identity.osProfileId,
        randomUUID(),
      );
      stagingPath = join(this.cloudsPath, `.cloud-create-${randomUUID()}`);
      await ensurePrivateDirectory(stagingPath);
      await persistGeneratedCloud(stagingPath, generated);
      await this.readAndVerifyCloud(stagingPath, cloudId, identity);

      const destination = join(this.cloudsPath, cloudId);
      try {
        await lstat(destination);
        throw new CloudAlreadyExistsError();
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
      await rename(stagingPath, destination);
      committed = true;
      await syncDirectory(this.cloudsPath);

      this.cloud = await this.readAndVerifyCloud(destination, cloudId, identity);
      return this.getState();
    } catch (error) {
      if (!committed && stagingPath) {
        await rm(stagingPath, { recursive: true, force: true }).catch((cleanupError: unknown) => {
          console.error("Could not remove an incomplete cloud staging directory.", cleanupError);
        });
      }
      if (committed) {
        this.failure =
          error instanceof Error
            ? error
            : new CloudStateError("Cloud activation completed but verification failed.", {
                cause: error,
              });
      }
      throw error;
    } finally {
      this.creating = false;
    }
  }

  private assertReady(): void {
    if (!this.initialized) {
      throw new CloudStateError("Local cloud state has not been initialized.");
    }
    if (this.failure) {
      throw new CloudStateError("Local cloud state could not be verified.", {
        cause: this.failure,
      });
    }
  }

  private async removeInterruptedStagingDirectories(): Promise<void> {
    const entries = await readdir(this.cloudsPath, { withFileTypes: true });
    for (const entry of entries) {
      if (!STAGING_NAME.test(entry.name)) continue;
      if (!entry.isDirectory()) {
        throw new CloudStateError("An invalid cloud staging path exists.");
      }
      await rm(join(this.cloudsPath, entry.name), { recursive: true });
    }
  }

  private async readLocalIdentity(): Promise<LocalIdentity> {
    const path = join(this.profilesPath, "local-identity.json");
    const value = await readJson(path);
    if (
      !isPlainRecord(value) ||
      Object.keys(value).sort().join(",") !== "format,osProfileId" ||
      value.format !== "merka.local-identity.v1" ||
      typeof value.osProfileId !== "string" ||
      !UUID_V4.test(value.osProfileId)
    ) {
      throw new CloudStateError("The local OS-profile identity is invalid.");
    }
    return { format: "merka.local-identity.v1", osProfileId: value.osProfileId };
  }

  private async ensureLocalIdentity(): Promise<LocalIdentity> {
    const path = join(this.profilesPath, "local-identity.json");
    try {
      return await this.readLocalIdentity();
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }

    const identity: LocalIdentity = {
      format: "merka.local-identity.v1",
      osProfileId: randomUUID(),
    };
    const file = await open(path, "wx", 0o600).catch(async (error: unknown) => {
      if (!isAlreadyExists(error)) throw error;
      return null;
    });
    if (!file) return this.readLocalIdentity();
    try {
      await file.writeFile(`${JSON.stringify(identity)}\n`, "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
    await setPrivateFilePermissions(path);
    await syncDirectory(dirname(path));
    return identity;
  }

  private async readAndVerifyCloud(
    cloudDirectory: string,
    expectedCloudId: string,
    identity: LocalIdentity,
  ): Promise<CloudSummary> {
    const genesisEnvelope = await readJson(join(cloudDirectory, "cloud.json"));
    const topologyEnvelope = await readJson(join(cloudDirectory, "topology.json"));
    const ownerPrivateKey = await readPrivateKey(join(cloudDirectory, "owner.key"));
    const nodePrivateKey = await readPrivateKey(join(cloudDirectory, "node.key"));
    const genesis = verifyGenesisEnvelope(genesisEnvelope);
    if (
      genesis.cloudId !== expectedCloudId ||
      !verifyPrivateKeyMatches(ownerPrivateKey, genesis.authorityPublicKey) ||
      !verifyPrivateKeyMatches(nodePrivateKey, genesis.initialDevicePublicKey)
    ) {
      throw new CloudStateError("Cloud identity or private keys do not match genesis.");
    }
    const topology = verifyTopologyEnvelope(topologyEnvelope, genesis.authorityPublicKey);
    if (
      topology.cloudId !== genesis.cloudId ||
      topology.deviceId !== genesis.initialDeviceId ||
      !topology.devicePublicKey.equals(genesis.initialDevicePublicKey)
    ) {
      throw new CloudStateError("Signed topology does not match the genesis record.");
    }
    const associationEnvelope = await readJson(
      join(
        cloudDirectory,
        "profile-associations",
        `${identity.osProfileId}.json`,
      ),
    );
    const association = verifyProfileAssociationEnvelope(
      associationEnvelope,
      genesis.authorityPublicKey,
    );
    if (association.cloudId !== genesis.cloudId || association.osProfileId !== identity.osProfileId) {
      throw new CloudStateError("The local profile association does not match this OS profile.");
    }
    return {
      id: genesis.cloudId,
      createdAt: new Date(genesis.createdAt * 1000).toISOString(),
      membership: "authority",
      directoryRegistration: "not_registered",
    };
  }
}

async function persistGeneratedCloud(
  stagingPath: string,
  cloud: GeneratedCloud,
): Promise<void> {
  const associationDirectory = join(stagingPath, "profile-associations");
  await ensurePrivateDirectory(associationDirectory);
  await writePrivateFile(join(stagingPath, "cloud.json"), cloud.genesis);
  await writePrivateFile(join(stagingPath, "topology.json"), cloud.topology);
  await writePrivateFile(
    join(stagingPath, "owner.key"),
    cloud.ownerPrivateKey.toString("base64"),
  );
  await writePrivateFile(
    join(stagingPath, "node.key"),
    cloud.nodePrivateKey.toString("base64"),
  );
  await writePrivateFile(
    join(associationDirectory, `${cloud.osProfileId}.json`),
    cloud.profileAssociation,
  );
  await syncDirectory(associationDirectory);
  await syncDirectory(stagingPath);
}

async function writePrivateFile(path: string, value: SignedEnvelope | string): Promise<void> {
  const content =
    typeof value === "string" ? `${value}\n` : `${JSON.stringify(value)}\n`;
  const file = await open(path, "wx", 0o600);
  try {
    await file.writeFile(content, "utf8");
    await file.sync();
  } finally {
    await file.close();
  }
  await setPrivateFilePermissions(path);
}

async function readJson(path: string): Promise<unknown> {
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.size < 1 || metadata.size > MAX_JSON_FILE_BYTES) {
    throw new CloudStateError(`Invalid local JSON file: ${path}`);
  }
  await assertPrivateFilePermissions(path, metadata.mode);
  const text = await readFile(path, "utf8");
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new CloudStateError(`Invalid JSON in local file: ${path}`, { cause: error });
  }
}

function decodePrivateKey(value: string): Buffer {
  const encoded = value.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new CloudStateError("A local private-key file is not valid Base64.");
  }
  const key = Buffer.from(encoded, "base64");
  if (key.toString("base64") !== encoded) {
    throw new CloudStateError("A local private-key file is not canonical Base64.");
  }
  return key;
}

async function readPrivateKey(path: string): Promise<Buffer> {
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.size < 1 || metadata.size > 16_384) {
    throw new CloudStateError("A local private-key file has an invalid type or size.");
  }
  await assertPrivateFilePermissions(path, metadata.mode);
  return decodePrivateKey(await readFile(path, "utf8"));
}

async function ensurePrivateDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const metadata = await lstat(path);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new CloudStateError(`A private service directory is not a regular directory: ${path}`);
  }
  if (process.platform !== "win32") {
    await chmod(path, 0o700);
    const securedMetadata = await lstat(path);
    if ((securedMetadata.mode & 0o077) !== 0) {
      throw new CloudStateError(`Could not restrict directory permissions: ${path}`);
    }
  }
}

async function setPrivateFilePermissions(path: string): Promise<void> {
  if (process.platform === "win32") return;
  await chmod(path, 0o600);
  const metadata = await lstat(path);
  await assertPrivateFilePermissions(path, metadata.mode);
}

async function assertPrivateFilePermissions(path: string, mode: number): Promise<void> {
  if (process.platform !== "win32" && (mode & 0o077) !== 0) {
    throw new CloudStateError(`A local private file is accessible to other users: ${path}`);
  }
}

async function syncDirectory(path: string): Promise<void> {
  if (process.platform === "win32") return;
  const directory = await open(path, "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNotFound(error: unknown): boolean {
  return isNodeError(error, "ENOENT");
}

function isAlreadyExists(error: unknown): boolean {
  return isNodeError(error, "EEXIST");
}

function isNodeError(error: unknown, code: string): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === code;
}
