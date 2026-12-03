import assert from "node:assert/strict";
import { test } from "node:test";
import { validateEnv } from "./validate-env.mjs";

const fixture = {
  BINDU_AUTH_MODE: "fixture", BINDU_PUBLIC_ORIGIN: "http://localhost:3000",
  BINDU_API_ORIGIN: "http://api:3001", BINDU_MODEL_PROVIDER: "fixture",
  BINDU_BROWSER_PROVIDER: "local", BINDU_TOOL_PROVIDER: "fixture",
};

test("fixture requires no secrets", () => {
  assert.deepEqual(validateEnv(fixture, "api"), []);
  assert.deepEqual(validateEnv(fixture, "web"), []);
});

test("public fixture origin fails closed", () => {
  assert.match(validateEnv({...fixture, BINDU_PUBLIC_ORIGIN: "https://example.com"}, "api").join(), /loopback/);
});

test("OAuth refuses insecure origins and fixture tools", () => {
  const problems = validateEnv({...fixture, BINDU_AUTH_MODE: "oauth"}, "api").join();
  assert.match(problems, /HTTPS origin/);
  assert.match(problems, /live model/);
  assert.match(problems, /RIVET_TOKEN is required/);
  assert.match(problems, /NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY is required/);
});

test("configuration errors never echo credentials", () => {
  const problems = validateEnv({...fixture, RIVET_ENDPOINT: "http://user:private-value@rivet:6420"}, "api").join();
  assert.match(problems, /RIVET_ENDPOINT/);
  assert.doesNotMatch(problems, /private-value/);
});

test("password test configuration is scoped to valid production fingerprints", () => {
  const account = `${"a".repeat(64)}:${"b".repeat(64)}`;
  assert.match(validateEnv({ ...fixture, BINDU_PASSWORD_TEST_ACCOUNT: account }, "web").join(), /Password testing requires/);
  const production = {
    ...fixture, BINDU_AUTH_MODE: "oauth", BINDU_PUBLIC_ORIGIN: "https://example.com",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test-key",
  };
  assert.deepEqual(validateEnv({ ...production, BINDU_PASSWORD_TEST_ACCOUNT: account }, "web"), []);
  assert.match(validateEnv({ ...production, BINDU_PASSWORD_TEST_ACCOUNT: "not-a-fingerprint" }, "web").join(), /Password testing requires/);
});
