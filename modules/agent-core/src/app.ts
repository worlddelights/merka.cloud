import {
  CloudAlreadyExistsError,
  CloudStateError,
  type CloudStore,
} from "./cloud-store";
import { cloudIdValidationMessage, healthResponse } from "@merka/core";
import { WorkspaceSessions } from "./sessions";

const MAX_CREATE_BODY_BYTES = 1024;
const SESSION_COOKIE = "merka_session";
const WORKSPACE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Start New - Merka</title>
    <link rel="stylesheet" href="/workspace.css">
    <script src="/workspace.js" defer></script>
  </head>
  <body>
    <main>
      <p class="eyebrow">MERKA WORKSPACE</p>
      <h1>Start a new cloud</h1>
      <p class="lead">Choose a cloud ID. It will also be the name used for a future
        <code>your-id.merka.cloud</code> address.</p>
      <p class="notice">This device will hold the initial authority key. There is no
        recovery quorum yet; if this key is lost, the cloud must be recreated.</p>
      <section id="cloud-state" aria-live="polite"></section>
      <form id="create-cloud" hidden>
        <label for="cloud-id">Cloud ID</label>
        <input id="cloud-id" name="cloudId" required minlength="8" maxlength="63"
          pattern="[a-z0-9][a-z0-9-]*[a-z0-9]" autocomplete="off"
          aria-describedby="cloud-id-help cloud-id-error">
        <p id="cloud-id-help">Use 8-63 lowercase letters, numbers, and hyphens. Do not start or end with a hyphen.</p>
        <p id="cloud-id-error" class="error" aria-live="polite"></p>
        <label class="consent">
          <input id="authority-consent" type="checkbox" required>
          I understand that this device holds the only authority key until I set up recovery.
        </label>
        <p id="request-error" class="error" role="alert"></p>
        <button id="create-button" type="submit" disabled>Create cloud</button>
      </form>
    </main>
  </body>
</html>`;

const WORKSPACE_CSS = `:root { color-scheme: light dark; font: 16px/1.55 system-ui, sans-serif; }
body { margin: 0; background: #10151d; color: #f1f5f9; }
main { max-width: 42rem; margin: 12vh auto; padding: 2rem; }
.eyebrow { color: #8ba9c9; font-size: .8rem; letter-spacing: .12em; }
h1 { font-size: clamp(2rem, 5vw, 3.2rem); line-height: 1.1; }
.lead { color: #bdc9d6; font-size: 1.15rem; }
.notice { border-left: 3px solid #e5aa59; padding: .8rem 1rem; background: #202833; }
label { display: block; margin-top: 1.5rem; font-weight: 650; }
input:not([type=checkbox]) { box-sizing: border-box; width: 100%; margin-top: .4rem; padding: .8rem; font: inherit; }
.consent { display: flex; gap: .65rem; align-items: flex-start; font-weight: 400; }
.consent input { margin-top: .45rem; }
button { margin-top: 1rem; padding: .75rem 1.2rem; font: inherit; font-weight: 650; cursor: pointer; }
button:disabled { cursor: not-allowed; opacity: .55; }
.error { min-height: 1.5em; color: #ff9e9e; }
code { color: #b9d7ff; }`;

const WORKSPACE_JS = `(() => {
  const form = document.querySelector("#create-cloud");
  const input = document.querySelector("#cloud-id");
  const validation = document.querySelector("#cloud-id-error");
  const requestError = document.querySelector("#request-error");
  const consent = document.querySelector("#authority-consent");
  const button = document.querySelector("#create-button");
  const state = document.querySelector("#cloud-state");
  const messageFor = (value) => {
    if (!value) return "Enter a cloud ID.";
    if (value.length < 8) return "Use at least 8 characters.";
    if (value.length > 63) return "Use no more than 63 characters.";
    if (value.startsWith("-") || value.endsWith("-")) return "A cloud ID cannot start or end with a hyphen.";
    if (!/^[a-z0-9-]+$/.test(value)) return "Use only lowercase letters, numbers, and hyphens.";
    return "";
  };
  const updateValidity = () => {
    const message = messageFor(input.value);
    validation.textContent = message;
    input.setAttribute("aria-invalid", message ? "true" : "false");
    button.disabled = Boolean(message) || !consent.checked;
  };
  const showState = (value) => {
    if (value.state === "configured") {
      state.textContent = "This device already has cloud " + value.cloud.id + ".";
      form.hidden = true;
      return;
    }
    form.hidden = false;
    updateValidity();
  };
  const loadState = async () => {
    const response = await fetch("/api/cloud", { headers: { accept: "application/json" } });
    if (!response.ok) throw new Error("Could not verify local cloud state.");
    showState(await response.json());
  };
  input.addEventListener("input", updateValidity);
  consent.addEventListener("change", updateValidity);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    updateValidity();
    if (button.disabled) return;
    button.disabled = true;
    requestError.textContent = "";
    try {
      const response = await fetch("/api/cloud", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ cloudId: input.value })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message || "Cloud creation failed.");
      showState(result);
    } catch (error) {
      requestError.textContent = error instanceof Error ? error.message : "Cloud creation failed.";
      updateValidity();
    }
  });
  loadState().catch((error) => {
    state.textContent = error instanceof Error ? error.message : "Could not verify local cloud state.";
  });
})();`;

const SECURITY_HEADERS = {
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
};

export interface AgentCoreHandlerOptions {
  store: CloudStore;
  sessions?: WorkspaceSessions;
  allowedBootstrapOrigins?: readonly string[];
}

export function createAgentCoreHandler({
  store,
  sessions = new WorkspaceSessions(),
  allowedBootstrapOrigins = [],
}: AgentCoreHandlerOptions): (request: Request) => Promise<Response> {
  return async (request) => {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json(healthResponse("agent-core"));
    }
    if (!isLoopbackHost(url, request.headers.get("host"))) {
      return jsonError("INVALID_HOST", "This service accepts loopback requests only.", 421);
    }
    if (request.method === "POST" && url.pathname === "/api/session/exchange") {
      return exchangeSession(request, sessions, allowedBootstrapOrigins);
    }
    if (request.method === "GET" && url.pathname === "/") {
      if (!hasWorkspaceSession(request, sessions)) {
        return jsonError("SESSION_REQUIRED", "A workspace session is required.", 401);
      }
      return new Response(WORKSPACE_HTML, {
        headers: {
          ...SECURITY_HEADERS,
          "content-type": "text/html; charset=utf-8",
        },
      });
    }
    if (request.method === "GET" && url.pathname === "/workspace.js") {
      if (!hasWorkspaceSession(request, sessions)) {
        return jsonError("SESSION_REQUIRED", "A workspace session is required.", 401);
      }
      return new Response(WORKSPACE_JS, {
        headers: {
          ...SECURITY_HEADERS,
          "content-type": "text/javascript; charset=utf-8",
        },
      });
    }
    if (request.method === "GET" && url.pathname === "/workspace.css") {
      if (!hasWorkspaceSession(request, sessions)) {
        return jsonError("SESSION_REQUIRED", "A workspace session is required.", 401);
      }
      return new Response(WORKSPACE_CSS, {
        headers: {
          ...SECURITY_HEADERS,
          "content-type": "text/css; charset=utf-8",
        },
      });
    }
    if (
      (request.method === "GET" || request.method === "POST") &&
      url.pathname === "/api/cloud"
    ) {
      if (!hasWorkspaceSession(request, sessions)) {
        return jsonError("SESSION_REQUIRED", "A workspace session is required.", 401);
      }
      if (request.headers.get("origin") !== url.origin) {
        return jsonError("INVALID_ORIGIN", "The request origin is not allowed.", 403);
      }
      if (request.method === "GET") {
        try {
          return Response.json(store.getState(), { headers: SECURITY_HEADERS });
        } catch (error) {
          return stateErrorResponse(error);
        }
      }
      const body = await parseCreateBody(request);
      if (!body.ok) return body.response;
      try {
        return Response.json(await store.create(body.cloudId), {
          status: 201,
          headers: SECURITY_HEADERS,
        });
      } catch (error) {
        if (error instanceof CloudAlreadyExistsError) {
          return jsonError("CLOUD_ALREADY_EXISTS", error.message, 409);
        }
        if (error instanceof TypeError) {
          return jsonError("INVALID_CLOUD_ID", error.message, 400);
        }
        if (error instanceof CloudStateError) return stateErrorResponse(error);
        console.error("Cloud creation failed.", error);
        return jsonError(
          "CLOUD_CREATE_FAILED",
          "Cloud creation did not complete. Check local service state before retrying.",
          500,
        );
      }
    }
    return jsonError("NOT_FOUND", "Route not found.", 404);
  };
}

async function exchangeSession(
  request: Request,
  sessions: WorkspaceSessions,
  allowedOrigins: readonly string[],
): Promise<Response> {
  const url = new URL(request.url);
  if (!isLoopbackHost(url, request.headers.get("host"))) {
    return jsonError("INVALID_HOST", "This service accepts loopback requests only.", 421);
  }
  const origin = request.headers.get("origin");
  if (!origin || !allowedOrigins.includes(origin)) {
    return jsonError("INVALID_ORIGIN", "The bootstrap origin is not allowed.", 403);
  }
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/x-www-form-urlencoded") {
    return jsonError("INVALID_CONTENT_TYPE", "Expected form-encoded session bootstrap.", 415);
  }
  const text = await readLimitedBody(request, 1024);
  if (text === null) {
    return jsonError("REQUEST_TOO_LARGE", "The request is too large.", 413);
  }
  const parameters = new URLSearchParams(text);
  const token = parameters.get("token");
  if (
    parameters.size !== 1 ||
    !token ||
    !/^[A-Za-z0-9_-]{43}$/.test(token)
  ) {
    return jsonError("INVALID_BOOTSTRAP_TOKEN", "The bootstrap token is invalid or expired.", 401);
  }
  const session = sessions.exchangeBootstrapToken(token);
  if (!session) {
    return jsonError("INVALID_BOOTSTRAP_TOKEN", "The bootstrap token is invalid or expired.", 401);
  }
  return new Response(null, {
    status: 303,
    headers: {
      ...SECURITY_HEADERS,
      location: "/",
      "set-cookie": `${SESSION_COOKIE}=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=1800`,
    },
  });
}

async function parseCreateBody(
  request: Request,
): Promise<{ ok: true; cloudId: string } | { ok: false; response: Response }> {
  const contentType = request.headers.get("content-type")?.split(";")[0].trim();
  if (contentType !== "application/json") {
    return {
      ok: false,
      response: jsonError("INVALID_CONTENT_TYPE", "Expected a JSON request body.", 415),
    };
  }
  const text = await readLimitedBody(request, MAX_CREATE_BODY_BYTES);
  if (text === null) {
    return {
      ok: false,
      response: jsonError("REQUEST_TOO_LARGE", "The request is too large.", 413),
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return {
      ok: false,
      response: jsonError("INVALID_JSON", "The request body is not valid JSON.", 400),
    };
  }
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(value).join(",") !== "cloudId" ||
    typeof (value as Record<string, unknown>).cloudId !== "string"
  ) {
    return {
      ok: false,
      response: jsonError("INVALID_REQUEST", "The request must contain only a cloudId string.", 400),
    };
  }
  const cloudId = (value as { cloudId: string }).cloudId;
  const validationMessage = cloudIdValidationMessage(cloudId);
  if (validationMessage) {
    return {
      ok: false,
      response: jsonError("INVALID_CLOUD_ID", validationMessage, 400),
    };
  }
  return { ok: true, cloudId };
}

function hasWorkspaceSession(request: Request, sessions: WorkspaceSessions): boolean {
  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) return false;
  const cookie = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${SESSION_COOKIE}=`));
  return sessions.isValidSession(cookie?.slice(SESSION_COOKIE.length + 1) ?? null);
}

function isLoopbackHost(url: URL, hostHeader: string | null): boolean {
  return (
    (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]") &&
    hostHeader !== null &&
    !hostHeader.includes("@") &&
    hostHeader.toLowerCase() === url.host.toLowerCase()
  );
}

async function readLimitedBody(request: Request, maximumBytes: number): Promise<string | null> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength) || Number(contentLength) > maximumBytes) return null;
  }
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > maximumBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(body);
}

function stateErrorResponse(error: unknown): Response {
  console.error("Local cloud state is unavailable.", error);
  return jsonError(
    "CLOUD_STATE_UNAVAILABLE",
    "Local cloud state could not be verified.",
    503,
  );
}

function jsonError(code: string, message: string, status: number): Response {
  return Response.json(
    { error: { code, message } },
    { status, headers: SECURITY_HEADERS },
  );
}
