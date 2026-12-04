import assert from "node:assert/strict";
import { createPublicKey, createVerify, generateKeyPairSync } from "node:crypto";
import { describe, test } from "node:test";
import { signJwt } from "../src/index.ts";

describe("Google service account sign-in", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const account = {
    client_email: "reader@example.iam.gserviceaccount.com",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    private_key_id: "key1",
  };
  const now = Date.UTC(2026, 10, 30, 12);
  const jwt = signJwt(account, ["https://www.googleapis.com/auth/analytics.readonly", "https://www.googleapis.com/auth/webmasters.readonly"], now);
  const [header, claims, signature] = jwt.split(".");

  test("the assertion is signed with the account's key", () => {
    const verified = createVerify("RSA-SHA256")
      .update(`${header}.${claims}`)
      .verify(createPublicKey(publicKey.export({ type: "spki", format: "pem" })), Buffer.from(signature, "base64url"));
    assert.ok(verified);
  });

  test("header and claims have the shape Google expects", () => {
    assert.deepEqual(JSON.parse(Buffer.from(header, "base64url").toString()), { alg: "RS256", typ: "JWT", kid: "key1" });
    assert.deepEqual(JSON.parse(Buffer.from(claims, "base64url").toString()), {
      iss: "reader@example.iam.gserviceaccount.com",
      scope: "https://www.googleapis.com/auth/analytics.readonly https://www.googleapis.com/auth/webmasters.readonly",
      aud: "https://oauth2.googleapis.com/token",
      iat: now / 1000,
      exp: now / 1000 + 3600,
    });
  });

  test("an account with its own token address is sent there", () => {
    const own = signJwt({ ...account, token_uri: "https://example.test/token" }, ["s"], now);
    assert.equal(JSON.parse(Buffer.from(own.split(".")[1], "base64url").toString()).aud, "https://example.test/token");
  });
});
