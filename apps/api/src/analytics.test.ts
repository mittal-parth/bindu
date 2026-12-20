/** Inspect the real SDK's outgoing batch without contacting PostHog. */
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { startAnalytics, stopAnalytics, track } from "./analytics.js";

const send = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ results: {} }));

beforeEach(() => {
  vi.stubGlobal("fetch", send.mockClear());
  vi.stubEnv("BINDU_AUTH_MODE", "development");
  vi.stubEnv("POSTHOG_REGION", "eu");
  vi.stubEnv("POSTHOG_PROJECT_TOKEN", "phc_fixture");
});

afterEach(async () => {
  await stopAnalytics();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("no token or fixture auth keeps analytics offline", async () => {
  vi.stubEnv("POSTHOG_PROJECT_TOKEN", "");
  startAnalytics();
  track("bot_created");
  await stopAnalytics();
  vi.stubEnv("POSTHOG_PROJECT_TOKEN", "phc_fixture");
  vi.stubEnv("BINDU_AUTH_MODE", "fixture");
  startAnalytics();
  track("message_sent");
  await stopAnalytics();
  expect(send).not.toHaveBeenCalled();
});

test("rejects unknown regions and personal keys without printing them", () => {
  vi.stubEnv("POSTHOG_REGION", "other");
  expect(startAnalytics).toThrow(/^PostHog requires a phc_ project token and POSTHOG_REGION set to us or eu$/);
  vi.stubEnv("POSTHOG_REGION", "us");
  vi.stubEnv("POSTHOG_PROJECT_TOKEN", "phx_private");
  expect(startAnalytics).toThrow(/^PostHog requires a phc_ project token and POSTHOG_REGION set to us or eu$/);
  expect(send).not.toHaveBeenCalled();
});

test.each([
  ["us", "oauth", "production"],
  ["eu", "development", "development"],
])("only tagged anonymous actions reach %s Cloud", async (region, mode, environment) => {
  vi.stubEnv("BINDU_AUTH_MODE", mode);
  vi.stubEnv("POSTHOG_REGION", region);
  vi.stubEnv("POSTHOG_RELEASE_ID", "private-release");
  startAnalytics();
  track("message_sent");
  // @ts-expect-error Even callers bypassing TypeScript cannot send arbitrary names.
  track("private@example.com");
  track("message_sent");
  await stopAnalytics();

  expect(send).toHaveBeenCalledTimes(1);
  const [url, init] = send.mock.calls[0];
  expect(url).toBe(`https://${region}.i.posthog.com/i/v1/analytics/events`);
  const body = JSON.parse(gunzipSync(init.body as Uint8Array).toString());
  const event = {
    event: "message_sent",
    uuid: expect.any(String),
    timestamp: expect.any(String),
    distinct_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
    options: { process_person_profile: false },
    properties: { app: "bindu", environment, $geoip_disable: true, $is_server: true },
  };
  expect(body).toEqual({ created_at: expect.any(String), batch: [event, event] });
  expect(body.batch[0].distinct_id).not.toBe(body.batch[1].distinct_id);
});
