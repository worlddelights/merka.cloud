import { randomBytes, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

const STATE_FORMAT = "merka.services-state.v1";
const MAX_STATE_BYTES = 65_536;

export interface IpcConfiguration {
  version: 1;
  key: Buffer;
  endpointId: string;
}

export async function loadOrCreateIpcConfiguration(
  servicesDirectory: string,
): Promise<IpcConfiguration> {
  await mkdir(servicesDirectory, { recursive: true, mode: 0o700 });
  const directoryMetadata = await lstat(servicesDirectory);
  if (!directoryMetadata.isDirectory() || directoryMetadata.isSymbolicLink()) {
    throw new Error("The Merka services path is not a regular directory.");
  }
  if (process.platform !== "win32") {
    await chmod(servicesDirectory, 0o700);
  }
  const statePath = join(servicesDirectory, "state.json");
  let state: Record<string, unknown>;
  try {
    const metadata = await lstat(statePath);
    if (!metadata.isFile() || metadata.size < 1 || metadata.size > MAX_STATE_BYTES) {
      throw new Error("The Merka services state file has an invalid type or size.");
    }
    if (process.platform !== "win32" && (metadata.mode & 0o077) !== 0) {
      throw new Error("The Merka services state file is accessible to other users.");
    }
    const parsed: unknown = JSON.parse(await readFile(statePath, "utf8"));
    if (!isPlainRecord(parsed) || parsed.format !== STATE_FORMAT) {
      throw new Error("The Merka services state file has an unsupported format.");
    }
    state = parsed;
  } catch (error) {
    if (!isNodeError(error, "ENOENT")) throw error;
    state = { format: STATE_FORMAT };
  }

  const configured = state.ipc;
  if (configured !== undefined) {
    if (
      !isPlainRecord(configured) ||
      configured.version !== 1 ||
      typeof configured.key !== "string" ||
      typeof configured.endpointId !== "string" ||
      !/^[0-9a-f-]{36}$/.test(configured.endpointId)
    ) {
      throw new Error("The saved Merka IPC configuration is invalid.");
    }
    const key = decodeKey(configured.key);
    return { version: 1, key, endpointId: configured.endpointId };
  }

  const configuration: IpcConfiguration = {
    version: 1,
    key: randomBytes(32),
    endpointId: randomUUID(),
  };
  state.ipc = {
    version: configuration.version,
    key: configuration.key.toString("base64url"),
    endpointId: configuration.endpointId,
  };
  await writeStateAtomically(statePath, state);
  return configuration;
}

export function ipcEndpointPath(
  servicesDirectory: string,
  endpointId: string,
): string {
  if (!/^[0-9a-f-]{36}$/.test(endpointId)) {
    throw new TypeError("The IPC endpoint identifier is invalid.");
  }
  return process.platform === "win32"
    ? `\\\\.\\pipe\\merka-agent-${endpointId}`
    : join(servicesDirectory, `merka-agent-${endpointId}.sock`);
}

async function writeStateAtomically(
  statePath: string,
  state: Record<string, unknown>,
): Promise<void> {
  const temporaryPath = `${statePath}.${randomUUID()}.partial`;
  const file = await open(temporaryPath, "wx", 0o600);
  try {
    await file.writeFile(`${JSON.stringify(state, null, 2)}\n`, "utf8");
    await file.sync();
  } finally {
    await file.close();
  }
  if (process.platform !== "win32") {
    await chmod(temporaryPath, 0o600);
  }
  try {
    await rename(temporaryPath, statePath);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
  if (process.platform !== "win32") {
    const directory = await open(dirname(statePath), "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }
}

function decodeKey(value: string): Buffer {
  if (!/^[A-Za-z0-9_-]{43}$/.test(value)) {
    throw new Error("The saved Merka IPC key is invalid.");
  }
  const key = Buffer.from(value, "base64url");
  if (key.length !== 32 || key.toString("base64url") !== value) {
    throw new Error("The saved Merka IPC key is invalid.");
  }
  return key;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNodeError(error: unknown, code: string): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === code;
}
