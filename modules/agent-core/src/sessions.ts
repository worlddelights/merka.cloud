import { randomBytes } from "node:crypto";

const BOOTSTRAP_TTL_MS = 60_000;
const SESSION_TTL_MS = 30 * 60_000;

export class WorkspaceSessions {
  private readonly bootstrapTokens = new Map<string, number>();
  private readonly sessions = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  issueBootstrapToken(): string {
    this.removeExpired(this.bootstrapTokens);
    const token = randomBytes(32).toString("base64url");
    this.bootstrapTokens.set(token, this.now() + BOOTSTRAP_TTL_MS);
    return token;
  }

  exchangeBootstrapToken(token: string): string | null {
    const expiresAt = this.bootstrapTokens.get(token);
    this.bootstrapTokens.delete(token);
    if (expiresAt === undefined || expiresAt <= this.now()) return null;
    const session = randomBytes(32).toString("base64url");
    this.sessions.set(session, this.now() + SESSION_TTL_MS);
    return session;
  }

  isValidSession(session: string | null): boolean {
    if (!session) return false;
    const expiresAt = this.sessions.get(session);
    if (expiresAt === undefined) return false;
    if (expiresAt <= this.now()) {
      this.sessions.delete(session);
      return false;
    }
    return true;
  }

  private removeExpired(values: Map<string, number>): void {
    const now = this.now();
    for (const [value, expiresAt] of values) {
      if (expiresAt <= now) values.delete(value);
    }
  }
}
