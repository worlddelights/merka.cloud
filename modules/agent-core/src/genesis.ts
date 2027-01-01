import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { cloudIdValidationMessage } from "@merka/core";
import cbor from "cbor";

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const COSE_SIGN1_TAG = 18;
const COSE_ALGORITHM_EDDSA = -8;

export interface SignedEnvelope {
  format: "merka.cloud.cose.v1";
  recordType: string;
  coseSign1: string;
}

export interface GenesisSummary {
  cloudId: string;
  createdAt: number;
  authorityPublicKey: Buffer;
  initialDeviceId: string;
  initialDevicePublicKey: Buffer;
}

export interface TopologySummary {
  cloudId: string;
  issuedAt: number;
  authorityKeyId: string;
  peerApiKey: Buffer;
  deviceId: string;
  devicePublicKey: Buffer;
}

export interface ProfileAssociationSummary {
  cloudId: string;
  revision: number;
  profileId: string;
  osProfileId: string;
  usernameHint: string;
  associatedAt: number;
}

export interface GeneratedCloud {
  cloudId: string;
  createdAt: number;
  ownerPrivateKey: Buffer;
  nodePrivateKey: Buffer;
  genesis: SignedEnvelope;
  topology: SignedEnvelope;
  profileAssociation: SignedEnvelope;
  profileId: string;
  osProfileId: string;
  usernameHint: string;
}

function canonicalCbor(value: unknown): Buffer {
  return cbor.encodeCanonical(value);
}

export function deviceIdFor(devicePublicKey: Uint8Array): string {
  if (devicePublicKey.byteLength !== 32) {
    throw new TypeError("An Ed25519 public key must be 32 bytes.");
  }
  const digest = createHash("sha256")
    .update("merka.device.id.v1", "utf8")
    .update(devicePublicKey)
    .digest("hex");
  return `urn:merka:device:${digest}`;
}

function publicKeyBytes(spkiDer: Uint8Array): Buffer {
  const der = Buffer.from(spkiDer);
  if (
    der.length !== ED25519_SPKI_PREFIX.length + 32 ||
    !der.subarray(0, ED25519_SPKI_PREFIX.length).equals(ED25519_SPKI_PREFIX)
  ) {
    throw new Error("Generated Ed25519 public key has an unexpected encoding.");
  }
  return der.subarray(ED25519_SPKI_PREFIX.length);
}

function createKeyPair(): { privateKey: Buffer; publicKey: Buffer } {
  const pair = generateKeyPairSync("ed25519", {
    privateKeyEncoding: { format: "der", type: "pkcs8" },
    publicKeyEncoding: { format: "der", type: "spki" },
  });
  return {
    privateKey: Buffer.from(pair.privateKey),
    publicKey: publicKeyBytes(pair.publicKey),
  };
}

function encodeEnvelope(
  recordType: string,
  payload: Map<string, unknown>,
  privateKeyDer: Uint8Array,
  cloudId: string,
): SignedEnvelope {
  const protectedHeaders = canonicalCbor(
    new Map<number, number | Buffer>([
      [1, COSE_ALGORITHM_EDDSA],
      [4, Buffer.from(cloudId, "utf8")],
    ]),
  );
  const payloadBytes = canonicalCbor(payload);
  const signatureStructure = canonicalCbor([
    "Signature1",
    protectedHeaders,
    Buffer.alloc(0),
    payloadBytes,
  ]);
  const privateKey = createPrivateKey({
    key: Buffer.from(privateKeyDer),
    format: "der",
    type: "pkcs8",
  });
  const signature = sign(null, signatureStructure, privateKey);
  const coseSign1 = canonicalCbor(
    new cbor.Tagged(COSE_SIGN1_TAG, [
      protectedHeaders,
      new Map(),
      payloadBytes,
      signature,
    ]),
  );
  return {
    format: "merka.cloud.cose.v1",
    recordType,
    coseSign1: coseSign1.toString("base64url"),
  };
}

interface DecodedEnvelope {
  payload: Map<unknown, unknown>;
  protectedHeaders: Map<unknown, unknown>;
  protectedBytes: Buffer;
  payloadBytes: Buffer;
  signature: Buffer;
}

function decodeEnvelope(
  value: unknown,
  expectedType: string,
): DecodedEnvelope {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(",") !== "coseSign1,format,recordType"
  ) {
    throw new Error("Signed record envelope has an invalid shape.");
  }
  const envelope = value as Partial<SignedEnvelope>;
  if (
    envelope.format !== "merka.cloud.cose.v1" ||
    envelope.recordType !== expectedType ||
    typeof envelope.coseSign1 !== "string" ||
    !/^[A-Za-z0-9_-]+$/.test(envelope.coseSign1)
  ) {
    throw new Error("Signed record envelope is invalid.");
  }

  const coseBytes = Buffer.from(envelope.coseSign1, "base64url");
  if (coseBytes.toString("base64url") !== envelope.coseSign1) {
    throw new Error("Signed record envelope has invalid Base64URL data.");
  }
  const decodedItems: unknown[] = cbor.decodeAllSync(coseBytes, { preferMap: true });
  if (decodedItems.length !== 1) {
    throw new Error("Signed record must contain exactly one CBOR item.");
  }
  const tagged = decodedItems[0];
  if (!(tagged instanceof cbor.Tagged) || tagged.tag !== COSE_SIGN1_TAG) {
    throw new Error("Signed record is not a COSE_Sign1 object.");
  }
  if (!canonicalCbor(tagged).equals(coseBytes)) {
    throw new Error("Signed record is not canonically encoded.");
  }
  if (
    !Array.isArray(tagged.value) ||
    tagged.value.length !== 4 ||
    !Buffer.isBuffer(tagged.value[0]) ||
    !(tagged.value[1] instanceof Map) ||
    !(tagged.value[2] instanceof Uint8Array) ||
    !(tagged.value[3] instanceof Uint8Array)
  ) {
    throw new Error("COSE_Sign1 fields are invalid.");
  }

  const [protectedBytes, unprotectedHeaders, payloadBytes, signature] = tagged.value;
  if (unprotectedHeaders.size !== 0 || !Buffer.isBuffer(protectedBytes)) {
    throw new Error("COSE_Sign1 headers are invalid.");
  }
  const protectedValues: unknown[] = cbor.decodeAllSync(protectedBytes, {
    preferMap: true,
  });
  if (protectedValues.length !== 1) {
    throw new Error("COSE_Sign1 protected headers must contain one CBOR item.");
  }
  const protectedHeaders = protectedValues[0];
  if (
    !(protectedHeaders instanceof Map) ||
    protectedHeaders.size !== 2 ||
    protectedHeaders.get(1) !== COSE_ALGORITHM_EDDSA ||
    !Buffer.isBuffer(protectedHeaders.get(4)) ||
    !canonicalCbor(protectedHeaders).equals(protectedBytes)
  ) {
    throw new Error("COSE_Sign1 protected headers are invalid.");
  }

  const payloadValues: unknown[] = cbor.decodeAllSync(payloadBytes, { preferMap: true });
  if (payloadValues.length !== 1) {
    throw new Error("Signed record payload must contain one CBOR item.");
  }
  const payload = payloadValues[0];
  if (!(payload instanceof Map)) {
    throw new Error("Signed record payload must be a CBOR map.");
  }
  const cloudId = payload.get("cloudId");
  const kid = protectedHeaders.get(4);
  if (
    typeof cloudId !== "string" ||
    cloudIdValidationMessage(cloudId) !== null ||
    !Buffer.isBuffer(kid) ||
    !kid.equals(Buffer.from(cloudId, "utf8")) ||
    !canonicalCbor(payload).equals(payloadBytes)
  ) {
    throw new Error("Signed record identity or payload encoding is invalid.");
  }
  return {
    payload,
    protectedHeaders,
    protectedBytes,
    payloadBytes: Buffer.from(payloadBytes),
    signature: Buffer.from(signature),
  };
}

export function verifyGenesisEnvelope(
  envelope: unknown,
): GenesisSummary {
  const decoded = decodeEnvelope(envelope, "merka.cloud.genesis.v1");
  const { payload } = decoded;
  const authorityPublicKey = payload.get("authorityPublicKey");
  const initialDevicePublicKey = payload.get("initialDevicePublicKey");
  const cloudId = payload.get("cloudId");
  const initialDeviceId = payload.get("initialDeviceId");
  const createdAt = payload.get("createdAt");
  if (
    typeof cloudId !== "string" ||
    cloudIdValidationMessage(cloudId) !== null ||
    !hasExactKeys(payload, [
      "authorityPublicKey",
      "cloudId",
      "createdAt",
      "initialDeviceId",
      "initialDevicePublicKey",
      "type",
      "version",
    ]) ||
    !(authorityPublicKey instanceof Uint8Array) ||
    authorityPublicKey.length !== 32 ||
    !(initialDevicePublicKey instanceof Uint8Array) ||
    initialDevicePublicKey.length !== 32 ||
    typeof initialDeviceId !== "string" ||
    initialDeviceId !== deviceIdFor(initialDevicePublicKey) ||
    !Number.isSafeInteger(createdAt) ||
    (createdAt as number) < 0 ||
    payload.get("type") !== "merka.cloud.genesis.v1" ||
    payload.get("version") !== 1
  ) {
    throw new Error("Genesis payload is invalid.");
  }
  verifyDecodedSignature(decoded, authorityPublicKey);
  return {
    cloudId: cloudId as string,
    createdAt: createdAt as number,
    authorityPublicKey: Buffer.from(authorityPublicKey),
    initialDeviceId,
    initialDevicePublicKey: Buffer.from(initialDevicePublicKey),
  };
}

export function verifyTopologyEnvelope(
  envelope: unknown,
  authorityPublicKey: Uint8Array,
): TopologySummary {
  const decoded = decodeEnvelope(envelope, "merka.cloud.topology.v1");
  const { payload } = decoded;
  const cloudId = payload.get("cloudId");
  const authorityKeyId = payload.get("authorityKeyId");
  const issuedAt = payload.get("issuedAt");
  const peerApiKey = payload.get("peerApiKey");
  const devices = payload.get("devices");
  if (
    payload.get("type") !== "merka.cloud.topology.v1" ||
    payload.get("version") !== 1 ||
    payload.get("topologyVersion") !== 1 ||
    typeof cloudId !== "string" ||
    cloudIdValidationMessage(cloudId) !== null ||
    !hasExactKeys(payload, [
      "authorityKeyId",
      "cloudId",
      "devices",
      "issuedAt",
      "peerApiKey",
      "topologyVersion",
      "type",
      "version",
    ]) ||
    authorityKeyId !== cloudId ||
    !Number.isSafeInteger(issuedAt) ||
    (issuedAt as number) < 0 ||
    !(peerApiKey instanceof Uint8Array) ||
    peerApiKey.length !== 32 ||
    !Array.isArray(devices) ||
    devices.length !== 1 ||
    !(devices[0] instanceof Map) ||
    !hasExactKeys(devices[0], ["deviceId", "publicKey"])
  ) {
    throw new Error("Topology payload is invalid.");
  }
  const deviceId = devices[0].get("deviceId");
  const devicePublicKey = devices[0].get("publicKey");
  if (
    typeof deviceId !== "string" ||
    !(devicePublicKey instanceof Uint8Array) ||
    devicePublicKey.length !== 32 ||
    deviceId !== deviceIdFor(devicePublicKey)
  ) {
    throw new Error("Initial topology device is invalid.");
  }
  verifyDecodedSignature(decoded, authorityPublicKey);
  return {
    cloudId,
    issuedAt: issuedAt as number,
    authorityKeyId,
    peerApiKey: Buffer.from(peerApiKey),
    deviceId,
    devicePublicKey: Buffer.from(devicePublicKey),
  };
}

export function verifyProfileAssociationEnvelope(
  envelope: unknown,
  authorityPublicKey: Uint8Array,
): ProfileAssociationSummary {
  const decoded = decodeEnvelope(envelope, "merka.profile-association.v1");
  const { payload } = decoded;
  const cloudId = payload.get("cloudId");
  const revision = payload.get("revision");
  const profileId = payload.get("profileId");
  const osProfileId = payload.get("osProfileId");
  const usernameHint = payload.get("usernameHint");
  const associatedAt = payload.get("associatedAt");
  if (
    payload.get("type") !== "merka.profile-association.v1" ||
    payload.get("version") !== 1 ||
    typeof cloudId !== "string" ||
    cloudIdValidationMessage(cloudId) !== null ||
    !hasExactKeys(payload, [
      "associatedAt",
      "cloudId",
      "osProfileId",
      "profileId",
      "revision",
      "type",
      "usernameHint",
      "version",
    ]) ||
    !Number.isSafeInteger(revision) ||
    (revision as number) < 1 ||
    typeof profileId !== "string" ||
    !isUuid(profileId) ||
    typeof osProfileId !== "string" ||
    !isUuid(osProfileId) ||
    typeof usernameHint !== "string" ||
    usernameHint.length < 1 ||
    usernameHint.length > 256 ||
    /[\u0000-\u001f\u007f]/.test(usernameHint) ||
    !Number.isSafeInteger(associatedAt) ||
    (associatedAt as number) < 0
  ) {
    throw new Error("Profile association payload is invalid.");
  }
  verifyDecodedSignature(decoded, authorityPublicKey);
  return {
    cloudId,
    revision: revision as number,
    profileId,
    osProfileId,
    usernameHint,
    associatedAt: associatedAt as number,
  };
}

function verifyDecodedSignature(decoded: DecodedEnvelope, authorityPublicKey: Uint8Array): void {
  if (
    authorityPublicKey.byteLength !== 32 ||
    typeof decoded.payload.get("cloudId") !== "string" ||
    cloudIdValidationMessage(decoded.payload.get("cloudId") as string) !== null
  ) {
    throw new Error("Signed record cloud ID or authority key is invalid.");
  }
  const signatureStructure = canonicalCbor([
    "Signature1",
    decoded.protectedBytes,
    Buffer.alloc(0),
    decoded.payloadBytes,
  ]);
  const publicKey = createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(authorityPublicKey)]),
    format: "der",
    type: "spki",
  });
  if (!verify(null, signatureStructure, publicKey, decoded.signature)) {
    throw new Error("COSE_Sign1 signature verification failed.");
  }
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function hasExactKeys(
  value: Map<unknown, unknown>,
  expectedKeys: readonly string[],
): boolean {
  if (value.size !== expectedKeys.length) return false;
  return [...value.keys()].every(
    (key) => typeof key === "string" && expectedKeys.includes(key),
  );
}

export function makeGenesis(
  cloudId: string,
  now: number,
  usernameHint: string,
  osProfileId: string,
  profileId: string,
): GeneratedCloud {
  const validationMessage = cloudIdValidationMessage(cloudId);
  if (validationMessage) {
    throw new TypeError(validationMessage);
  }
  if (!Number.isSafeInteger(now) || now < 0) {
    throw new TypeError("Genesis time must be a non-negative integer.");
  }
  if (
    usernameHint.length < 1 ||
    usernameHint.length > 256 ||
    /[\u0000-\u001f\u007f]/.test(usernameHint)
  ) {
    throw new TypeError("The OS username is not valid as a profile matching hint.");
  }
  if (!isUuid(osProfileId) || !isUuid(profileId)) {
    throw new TypeError("Profile identifiers must be version-4 UUIDs.");
  }

  const authority = createKeyPair();
  const device = createKeyPair();
  const deviceId = deviceIdFor(device.publicKey);
  const peerApiKey = randomBytes(32);

  const genesis = encodeEnvelope(
    "merka.cloud.genesis.v1",
    new Map<string, unknown>([
      ["type", "merka.cloud.genesis.v1"],
      ["version", 1],
      ["cloudId", cloudId],
      ["createdAt", now],
      ["authorityPublicKey", authority.publicKey],
      ["initialDeviceId", deviceId],
      ["initialDevicePublicKey", device.publicKey],
    ]),
    authority.privateKey,
    cloudId,
  );
  const topology = encodeEnvelope(
    "merka.cloud.topology.v1",
    new Map<string, unknown>([
      ["type", "merka.cloud.topology.v1"],
      ["version", 1],
      ["cloudId", cloudId],
      ["topologyVersion", 1],
      ["issuedAt", now],
      ["authorityKeyId", cloudId],
      ["peerApiKey", peerApiKey],
      [
        "devices",
        [new Map<string, unknown>([["deviceId", deviceId], ["publicKey", device.publicKey]])],
      ],
    ]),
    authority.privateKey,
    cloudId,
  );
  const profileAssociation = encodeEnvelope(
    "merka.profile-association.v1",
    new Map<string, unknown>([
      ["type", "merka.profile-association.v1"],
      ["version", 1],
      ["cloudId", cloudId],
      ["revision", 1],
      ["profileId", profileId],
      ["osProfileId", osProfileId],
      ["usernameHint", usernameHint],
      ["associatedAt", now],
    ]),
    authority.privateKey,
    cloudId,
  );

  return {
    cloudId,
    createdAt: now,
    ownerPrivateKey: authority.privateKey,
    nodePrivateKey: device.privateKey,
    genesis,
    topology,
    profileAssociation,
    profileId,
    osProfileId,
    usernameHint,
  };
}

export function verifyPrivateKeyMatches(
  privateKeyDer: Uint8Array,
  expectedPublicKey: Uint8Array,
): boolean {
  const privateKey = createPrivateKey({
    key: Buffer.from(privateKeyDer),
    format: "der",
    type: "pkcs8",
  });
  const publicKey = createPublicKey(privateKey).export({ format: "der", type: "spki" });
  return publicKeyBytes(publicKey).equals(Buffer.from(expectedPublicKey));
}
