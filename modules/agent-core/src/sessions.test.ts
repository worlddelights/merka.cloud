import { describe, expect, test } from "bun:test";
import { WorkspaceSessions } from "./sessions";

describe("WorkspaceSessions", () => {
  test("bootstrap tokens are single-use and expire after one minute", () => {
    let now = 1_000;
    const sessions = new WorkspaceSessions(() => now);
    const token = sessions.issueBootstrapToken();
    const session = sessions.exchangeBootstrapToken(token);

    expect(session).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(sessions.exchangeBootstrapToken(token)).toBeNull();

    const expiredToken = sessions.issueBootstrapToken();
    now += 60_000;
    expect(sessions.exchangeBootstrapToken(expiredToken)).toBeNull();
  });

  test("session cookies expire after thirty minutes", () => {
    let now = 1_000;
    const sessions = new WorkspaceSessions(() => now);
    const session = sessions.exchangeBootstrapToken(sessions.issueBootstrapToken());

    expect(sessions.isValidSession(session)).toBe(true);
    now += 30 * 60_000;
    expect(sessions.isValidSession(session)).toBe(false);
  });
});
