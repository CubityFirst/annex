import { describe, it, expect } from "vitest";
import { b64url, signJwt, verifyJwt } from "./jwt";
import type { SessionToken as Session } from "./jwt";

const SECRET = "test-jwt-secret";
const PAYLOAD: Session = {
  userId: "user-abc",
  email: "test@example.com",
  expiresAt: Date.now() + 60_000,
};

const segment = (value: object) => b64url(new TextEncoder().encode(JSON.stringify(value)));

describe("signJwt / verifyJwt", () => {
  it("round-trips: verify returns the original payload, optional fields included", async () => {
    const payload: Session = { ...PAYLOAD, isAdmin: true, sid: "session-uuid" };
    expect(await verifyJwt(await signJwt(payload, SECRET), SECRET)).toEqual(payload);
  });

  it("returns null when verified with the wrong secret", async () => {
    const token = await signJwt(PAYLOAD, SECRET);
    expect(await verifyJwt(token, "wrong-secret")).toBeNull();
  });

  it("returns null for a token with only two parts", async () => {
    expect(await verifyJwt("header.payload", SECRET)).toBeNull();
  });

  it("returns null for an empty string", async () => {
    expect(await verifyJwt("", SECRET)).toBeNull();
  });

  it("returns null for a token with a tampered payload", async () => {
    const token = await signJwt(PAYLOAD, SECRET);
    const [h, , s] = token.split(".");
    const tampered = segment({ ...PAYLOAD, isAdmin: true });
    expect(await verifyJwt(`${h}.${tampered}.${s}`, SECRET)).toBeNull();
  });

  it("returns null for an expired token", async () => {
    const expired: Session = { ...PAYLOAD, expiresAt: Date.now() - 1000 };
    const token = await signJwt(expired, SECRET);
    expect(await verifyJwt(token, SECRET)).toBeNull();
  });

  it("rejects a token whose header alg is not HS256", async () => {
    const token = await signJwt(PAYLOAD, SECRET);
    const [, body, sig] = token.split(".");
    // Replace the header with one that claims `alg: none` while keeping the
    // body and (now-invalid) signature - the alg check must reject before
    // the signature is consulted.
    const noneHeader = segment({ alg: "none", typ: "JWT" });
    expect(await verifyJwt(`${noneHeader}.${body}.${sig}`, SECRET)).toBeNull();
  });

  it("rejects a token whose header typ is not JWT", async () => {
    const token = await signJwt(PAYLOAD, SECRET);
    const [, body, sig] = token.split(".");
    const wrongTyp = segment({ alg: "HS256", typ: "JWE" });
    expect(await verifyJwt(`${wrongTyp}.${body}.${sig}`, SECRET)).toBeNull();
  });

  it("rejects a token with an unparseable header", async () => {
    const token = await signJwt(PAYLOAD, SECRET);
    const [, body, sig] = token.split(".");
    expect(await verifyJwt(`!!!.${body}.${sig}`, SECRET)).toBeNull();
  });

  it("returns null (not a throw) for a signature that is not valid base64", async () => {
    const token = await signJwt(PAYLOAD, SECRET);
    const [h, body] = token.split(".");
    await expect(verifyJwt(`${h}.${body}.!!!not-base64!!!`, SECRET)).resolves.toBeNull();
  });

  it("rejects a correctly-signed token that lacks expiresAt", async () => {
    const noExpiry = { userId: "user-abc", email: "test@example.com" } as unknown as Session;
    const token = await signJwt(noExpiry, SECRET);
    expect(await verifyJwt(token, SECRET)).toBeNull();
  });

  it("rejects a correctly-signed token whose expiresAt is not a number", async () => {
    const badExpiry = { ...PAYLOAD, expiresAt: "9999999999999" } as unknown as Session;
    const token = await signJwt(badExpiry, SECRET);
    expect(await verifyJwt(token, SECRET)).toBeNull();
  });
});
