import { homedir } from "node:os";
import { join } from "node:path";
import { createAgentCoreHandler } from "./app";
import { CloudStore } from "./cloud-store";
import { ipcEndpointPath, loadOrCreateIpcConfiguration } from "./ipc-key";
import { startIpcServer } from "./ipc-server";
import { WorkspaceSessions } from "./sessions";

export interface AgentCoreRuntime {
  stop(): Promise<void>;
}

export interface AgentCoreOptions {
  merkaHome?: string;
  hostname?: string;
  port?: number;
  allowedBootstrapOrigins?: readonly string[];
}

export async function startAgentCore(
  options: AgentCoreOptions = {},
): Promise<AgentCoreRuntime> {
  const merkaHome = options.merkaHome ?? Bun.env.MERKA_HOME ?? join(homedir(), "merka");
  const hostname = options.hostname ?? Bun.env.HOST ?? "127.0.0.1";
  const port = options.port ?? Number(Bun.env.PORT ?? "13338");
  if (!["127.0.0.1", "localhost", "::1"].includes(hostname)) {
    throw new Error("agent-core must bind to a loopback interface.");
  }
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new RangeError(`PORT must be an integer from 1 to 65535; received ${port}`);
  }

  const cloudStore = new CloudStore(merkaHome);
  await cloudStore.initialize();
  const sessions = new WorkspaceSessions();
  const handler = createAgentCoreHandler({
    store: cloudStore,
    sessions,
    allowedBootstrapOrigins:
      options.allowedBootstrapOrigins ??
      ["tauri://localhost", "http://tauri.localhost", "http://127.0.0.1:1420"],
  });
  const servicesDirectory = join(merkaHome, "services");
  const ipcConfiguration = await loadOrCreateIpcConfiguration(servicesDirectory);
  const endpointPath = ipcEndpointPath(servicesDirectory, ipcConfiguration.endpointId);
  const ipcServer = await startIpcServer(
    endpointPath,
    ipcConfiguration.key,
    () => sessions.issueBootstrapToken(),
  );

  let server: ReturnType<typeof Bun.serve>;
  try {
    server = Bun.serve({ hostname, port, fetch: handler });
  } catch (error) {
    try {
      await ipcServer.close();
    } catch (cleanupError) {
      console.error("Could not close agent-core IPC after HTTP startup failed.", cleanupError);
    }
    throw error;
  }

  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    await ipcServer.close();
    await server.stop(true);
  };
  console.log(`agent-core listening on http://${server.hostname}:${server.port}`);
  return { stop };
}

if (import.meta.main) {
  void startAgentCore().catch((error: unknown) => {
    console.error("agent-core failed to start.", error);
    process.exitCode = 1;
  });
}
