import { describe, expect, test } from "bun:test";
import { cloudIdValidationMessage, healthResponse, PROTOCOL_VERSION } from "./index";

describe("healthResponse", () => {
  test("includes the shared protocol version and service identity", () => {
    expect(healthResponse("agent-core")).toEqual({
      protocolVersion: PROTOCOL_VERSION,
      service: "agent-core",
      status: "ok",
    });
  });
});

describe("cloudIdValidationMessage", () => {
  test("accepts DNS-label cloud IDs from 8 through 63 characters", () => {
    expect(cloudIdValidationMessage("family-home")).toBeNull();
    expect(cloudIdValidationMessage("abcdefg1")).toBeNull();
    expect(cloudIdValidationMessage(`a${"b".repeat(61)}z`)).toBeNull();
  });

  test("explains length, character, and boundary validation failures", () => {
    expect(cloudIdValidationMessage("")).toBe("Enter a cloud ID.");
    expect(cloudIdValidationMessage("short")).toBe("Use at least 8 characters.");
    expect(cloudIdValidationMessage("a".repeat(64))).toBe("Use no more than 63 characters.");
    expect(cloudIdValidationMessage("-family1")).toBe(
      "A cloud ID cannot start or end with a hyphen.",
    );
    expect(cloudIdValidationMessage("Family-1")).toBe(
      "Use only lowercase letters, numbers, and hyphens.",
    );
  });
});
