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
