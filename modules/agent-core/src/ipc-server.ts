import { timingSafeEqual } from "node:crypto";
import { chmod, lstat, rm } from "node:fs/promises";
import { createServer, type Server } from "node:net";

const MAX_MESSAGE_BYTES = 4096;

export interface IpcServer {
  close(): Promise<void>;
}

export async function startIpcServer(
  endpointPath: string,
  key: Uint8Array,
  issueBootstrapToken: () => string,
): Promise<IpcServer> {
  if (key.byteLength !== 32) {
    throw new TypeError("The IPC key must contain 32 bytes.");
  }
  if (process.platform !== "win32") {
    try {
      const metadata = await lstat(endpointPath);
      if (!metadata.isSocket()) {
        throw new Error("The Merka IPC endpoint path is not a socket.");
      }
      await rm(endpointPath);
    } catch (error) {
      if (!isNodeError(error, "ENOENT")) throw error;
    }
  }

  const server: Server = createServer((socket) => {
    let input = Buffer.alloc(0);
    let responded = false;
    socket.setTimeout(3000, () => socket.destroy());
    socket.on("data", (chunk: Buffer) => {
      if (responded) return;
      input = Buffer.concat([input, chunk]);
      if (input.length > MAX_MESSAGE_BYTES) {
        responded = true;
        socket.end(`${JSON.stringify({ error: "invalid_request" })}\n`);
        return;
      }
      const newline = input.indexOf(0x0a);
      if (newline < 0) return;
      responded = true;
      let request: unknown;
      try {
        request = JSON.parse(input.subarray(0, newline).toString("utf8"));
      } catch {
        socket.end(`${JSON.stringify({ error: "invalid_request" })}\n`);
        return;
      }
      if (!isBootstrapRequest(request) || !keysMatch(request.key, key)) {
        socket.end(`${JSON.stringify({ error: "unauthorized" })}\n`);
        return;
      }
      try {
        socket.end(`${JSON.stringify({ token: issueBootstrapToken() })}\n`);
      } catch (error) {
        console.error("Could not issue a Workspace bootstrap token.", error);
        socket.destroy();
      }
    });
    socket.on("error", (error) => {
      console.error("Merka IPC connection failed.", error.message);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpointPath, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  if (process.platform !== "win32") {
    await chmod(endpointPath, 0o600);
  }
  return {
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      if (process.platform !== "win32") {
        await rm(endpointPath, { force: true });
      }
    },
  };
}

interface BootstrapRequest {
  type: "workspace.bootstrap";
  version: 1;
  key: string;
}

function isBootstrapRequest(value: unknown): value is BootstrapRequest {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const request = value as Record<string, unknown>;
  return (
    Object.keys(request).sort().join(",") === "key,type,version" &&
    request.type === "workspace.bootstrap" &&
    request.version === 1 &&
    typeof request.key === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(request.key)
  );
}

function keysMatch(candidate: string, expected: Uint8Array): boolean {
  const candidateBytes = Buffer.from(candidate, "base64url");
  return (
    candidateBytes.length === expected.byteLength &&
    candidateBytes.toString("base64url") === candidate &&
    timingSafeEqual(candidateBytes, Buffer.from(expected))
  );
}

function isNodeError(error: unknown, code: string): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === code;
}
