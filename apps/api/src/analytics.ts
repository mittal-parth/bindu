/** Count product actions without linking events to a person, browser, bot or run. */
import { randomUUID } from "node:crypto";
import { PostHog } from "posthog-node";

const events = [
  "bot_created", "message_sent", "scheduled_run_queued",
  "run_completed", "run_failed", "run_cancelled", "run_interrupted",
  "schedule_created", "schedule_paused", "schedule_resumed", "schedule_deleted",
] as const;
type ProductEvent = typeof events[number];

let client: PostHog | undefined;

/** Require an explicit Cloud region so a missing setting never routes events elsewhere. */
export function startAnalytics() {
  const token = process.env.POSTHOG_PROJECT_TOKEN?.trim();
  if (!token || process.env.BINDU_AUTH_MODE === "fixture") return;
  const region = process.env.POSTHOG_REGION;
  if (!/^phc_[a-zA-Z0-9_-]+$/.test(token) || (region !== "us" && region !== "eu")) {
    throw new Error("PostHog requires a phc_ project token and POSTHOG_REGION set to us or eu");
  }

  const environment = process.env.BINDU_AUTH_MODE === "oauth" ? "production" : "development";
  client = new PostHog(token, {
    host: `https://${region}.i.posthog.com`,
    enableExceptionAutocapture: false,
    captureTracingHeaders: false,
    // Rebuild the payload so SDK context and future fields cannot carry user data.
    beforeSend: ({ event }) => events.some(name => name === event) ? {
      event,
      distinctId: randomUUID(),
      options: { process_person_profile: false },
      properties: { app: "bindu", environment, $geoip_disable: true, $is_server: true },
    } : null,
  });
}

/** Only event names can enter the SDK. Delivery happens off the request path. */
export function track(event: ProductEvent) {
  client?.capture({ event });
}

/** Give the last batch a bounded opportunity to leave during graceful shutdown. */
export async function stopAnalytics() {
  const active = client;
  client = undefined;
  await active?.shutdown(3000).catch(() => {});
}
