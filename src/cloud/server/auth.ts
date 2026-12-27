import { createHmac, timingSafeEqual } from "node:crypto";

import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";

import {
  authUserPath,
  credentialIndexPath,
  decodeBase64UrlToBytes,
  encodeBase64UrlBytes,
  isCredentialFileName,
  type CloudUser,
} from "../contracts";
import type { CloudBlobStore } from "./blob-store";

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const RP_NAME = "Fantassist";

export const SESSION_COOKIE = "fantassist_session";
export const CHALLENGE_COOKIE = "fantassist_passkey_challenge";

export interface StoredPasskey {
  readonly credentialId: string;
  readonly publicKey: string;
  readonly counter: number;
  readonly transports?: readonly string[];
  readonly deviceType?: string;
  readonly backedUp?: boolean;
  readonly createdAt: string;
}

export interface StoredUser extends CloudUser {
  readonly createdAt: string;
  readonly passkeys: readonly StoredPasskey[];
}

interface CredentialIndex {
  readonly userId: string;
}

export type ChallengePayload =
  | { readonly purpose: "register"; readonly userId: string; readonly displayName: string; readonly challenge: string }
  | { readonly purpose: "login"; readonly challenge: string };

interface SignedPayload<T> {
  readonly data: T;
  readonly exp: number;
  readonly nonce: string;
}

export function createSessionToken(userId: string, secret: string, now = Date.now()): string {
  return signPayload({ userId }, SESSION_TTL_MS, secret, now);
}

export function verifySessionToken(token: string, secret: string, now = Date.now()): { readonly userId: string } | null {
  const data = verifySignedPayload<{ userId?: unknown }>(token, secret, now);
  return data && typeof data.userId === "string" ? { userId: data.userId } : null;
}

export function createChallengeToken(payload: ChallengePayload, secret: string, now = Date.now()): string {
  return signPayload(payload, CHALLENGE_TTL_MS, secret, now);
}

export function verifyChallengeToken(token: string, secret: string, now = Date.now()): ChallengePayload | null {
  const data = verifySignedPayload<Record<string, unknown>>(token, secret, now);
  if (!data || typeof data.challenge !== "string") return null;
  if (data.purpose === "login") return { purpose: "login", challenge: data.challenge };
  if (data.purpose === "register" && typeof data.userId === "string" && typeof data.displayName === "string") {
    return { purpose: "register", userId: data.userId, displayName: data.displayName, challenge: data.challenge };
  }
  return null;
}

export async function getStoredUser(store: CloudBlobStore, userId: string): Promise<StoredUser | null> {
  const value = await store.getJson<StoredUser>(authUserPath(userId));
  if (!value) return null;
  if (value.id !== userId || typeof value.displayName !== "string" || !Array.isArray(value.passkeys)) {
    throw new Error("Stored cloud user record is invalid");
  }
  return value;
}

export async function beginPasskeyRegistration(
  store: CloudBlobStore,
  input: { readonly displayName: string; readonly rpID: string; readonly userId?: string }
): Promise<{ readonly options: Awaited<ReturnType<typeof generateRegistrationOptions>>; readonly userId: string }> {
  const displayName = normalizeDisplayName(input.displayName);
  const userId = input.userId ?? crypto.randomUUID();
  const existing = await getStoredUser(store, userId);
  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: input.rpID,
    userName: displayName,
    userDisplayName: displayName,
    userID: new TextEncoder().encode(userId),
    attestationType: "none",
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "preferred",
    },
    excludeCredentials: (existing?.passkeys ?? []).map((passkey) => ({
      id: passkey.credentialId,
      transports: passkey.transports ? [...passkey.transports] : undefined,
    })),
  });
  return { options, userId };
}

export async function completePasskeyRegistration(
  store: CloudBlobStore,
  input: {
    readonly userId: string;
    readonly displayName: string;
    readonly response: RegistrationResponseJSON;
    readonly expectedChallenge: string;
    readonly expectedOrigin: string;
    readonly expectedRPID: string;
  }
): Promise<CloudUser> {
  const verification = await verifyRegistrationResponse({
    response: input.response,
    expectedChallenge: input.expectedChallenge,
    expectedOrigin: input.expectedOrigin,
    expectedRPID: input.expectedRPID,
    requireUserVerification: true,
  });
  if (!verification.verified) throw new Error("Passkey registration could not be verified");
  const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
  const existing = await getStoredUser(store, input.userId);
  const passkey: StoredPasskey = {
    credentialId: credential.id,
    publicKey: encodeBase64UrlBytes(credential.publicKey),
    counter: credential.counter,
    transports: credential.transports,
    deviceType: credentialDeviceType,
    backedUp: credentialBackedUp,
    createdAt: new Date().toISOString(),
  };
  const user: StoredUser = {
    id: input.userId,
    displayName: existing?.displayName ?? normalizeDisplayName(input.displayName),
    createdAt: existing?.createdAt ?? new Date().toISOString(),
    passkeys: [
      ...(existing?.passkeys ?? []).filter((candidate) => candidate.credentialId !== passkey.credentialId),
      passkey,
    ],
  };
  await store.putJson(credentialIndexPath(passkey.credentialId), { userId: user.id } satisfies CredentialIndex);
  await store.putJson(authUserPath(user.id), user);
  return { id: user.id, displayName: user.displayName };
}

export async function beginPasskeyLogin(rpID: string) {
  return generateAuthenticationOptions({
    rpID,
    userVerification: "preferred",
  });
}

export async function completePasskeyLogin(
  store: CloudBlobStore,
  input: {
    readonly response: AuthenticationResponseJSON;
    readonly expectedChallenge: string;
    readonly expectedOrigin: string;
    readonly expectedRPID: string;
  }
): Promise<CloudUser | null> {
  if (!isCredentialFileName(input.response.id)) return null;
  const index = await store.getJson<CredentialIndex>(credentialIndexPath(input.response.id));
  if (!index || typeof index.userId !== "string") return null;
  const user = await getStoredUser(store, index.userId);
  const passkey = user?.passkeys.find((candidate) => candidate.credentialId === input.response.id);
  if (!user || !passkey) return null;
  const verification = await verifyAuthenticationResponse({
    response: input.response,
    expectedChallenge: input.expectedChallenge,
    expectedOrigin: input.expectedOrigin,
    expectedRPID: input.expectedRPID,
    credential: {
      id: passkey.credentialId,
      publicKey: decodeBase64UrlToBytes(passkey.publicKey),
      counter: passkey.counter,
      transports: passkey.transports ? [...passkey.transports] : undefined,
    },
    requireUserVerification: true,
  });
  if (!verification.verified) return null;
  const updated: StoredUser = {
    ...user,
    passkeys: user.passkeys.map((candidate) => candidate.credentialId === passkey.credentialId
      ? {
          ...candidate,
          counter: Math.max(candidate.counter, verification.authenticationInfo.newCounter),
          backedUp: verification.authenticationInfo.credentialBackedUp,
          deviceType: verification.authenticationInfo.credentialDeviceType,
        }
      : candidate),
  };
  await store.putJson(authUserPath(user.id), updated);
  return { id: updated.id, displayName: updated.displayName };
}

export function normalizeDisplayName(value: unknown): string {
  if (typeof value !== "string") throw new Error("A name is required to create a passkey");
  const trimmed = value.trim();
  if (!trimmed) throw new Error("A name is required to create a passkey");
  if (trimmed.length > 80) throw new Error("Passkey name must be 80 characters or fewer");
  return trimmed;
}

function signPayload<T>(data: T, ttlMs: number, secret: string, now: number): string {
  const payload: SignedPayload<T> = {
    data,
    exp: now + ttlMs,
    nonce: crypto.randomUUID(),
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", secret).update(encoded).digest("base64url");
  return `${encoded}.${signature}`;
}

function verifySignedPayload<T>(token: string, secret: string, now: number): T | null {
  const [encoded, signature, ...rest] = token.split(".");
  if (!encoded || !signature || rest.length > 0) return null;
  const expected = createHmac("sha256", secret).update(encoded).digest("base64url");
  const actualBytes = Buffer.from(signature);
  const expectedBytes = Buffer.from(expected);
  if (actualBytes.length !== expectedBytes.length || !timingSafeEqual(actualBytes, expectedBytes)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as SignedPayload<T>;
    if (!payload || typeof payload.exp !== "number" || payload.exp <= now) return null;
    return payload.data;
  } catch {
    return null;
  }
}
