# Bindu

Bindu is an open source Grok Bot / Muse alternative built on [Rivet](https://rivet.dev/) Actors.

## Features

- Create bots with their own instructions, chat history, and schedules.
- Open the three-dot menu in mobile chat to rename the bot or find a message. Press ⌘F or Ctrl+F to search the current chat with a keyboard.
- Share one memory across all your bots. Ask a bot to remember or forget something, and Bindu also notes lasting facts after a chat goes quiet. Review, edit, clear or turn it off in Profile → Settings → Memory.
- Choose the theme, toggle spell check, view keyboard shortcuts or require ⌘ Return (Ctrl+Enter on other keyboards) to send a message in **Profile → Settings → General**. These preferences stay in this browser.
- Import from another assistant in **Profile → Settings → Bots → Import**. Send the prompt once and paste the full reply. Bindu imports a single assistant or all the bots and schedules it can access, even if some are missing. You can turn off importing bot notes and shared facts. Skills and handover notes become bot instructions. Event triggers, app sign-ins and chat history stay with the original assistant. Existing Grok Bot exports also work.
- Imported schedules start automatically unless explicitly paused. Turn off matching schedules in the original assistant to avoid duplicate runs. Check the import summary for skipped items and reconnect any apps your bots need.
- Attach, paste or drop up to 10 JPEG, PNG or WebP images per message (5 MB each). Chat keeps private, resized copies for follow-ups.
- Read streaming replies with Markdown, including links, lists, tables, and code.
- Search the public web and get links to sources when Tavily is configured.
- Ask a bot to schedule work in chat. Pause or resume it from the schedule panel.
- Connect managed apps in chat or the Apps directory, resume the same task and review changes before they run.
- Ask a bot to browse a site, review consequential actions, take control, and view screenshots or replays.
- Reopen chat to see updates from runs that kept going in the background.
- Install Bindu as a web app and turn on private notifications per device.

## Data flow

![Bindu’s AWS data flow showing DNS, Google sign-in through Supabase, Rivet and Pi Durable, Sarvam, AgentCore Browser, private storage, connected apps through Composio, public web search through Tavily, and AWS operations.](docs/chat-data-flow.svg)

[Editable Excalidraw diagram](docs/chat-data-flow.excalidraw)

## Run locally

Use Node.js 24 and pnpm 11.25.0.

```sh
pnpm install --frozen-lockfile
pnpm --filter @bindu/providers exec playwright install chromium
pnpm dev:fixture
```

- Open [localhost:3000](http://localhost:3000) and select **Get started**, then pick a test account. This mode uses demo data and needs no API keys.
- For live development sign-in, export the Supabase settings from [.env.example](.env.example), use a pre-created email/password account, and run `pnpm dev`.
- To use the live model, set `BINDU_MODEL_PROVIDER=sarvam` and export `SARVAM_API_KEY`. See the [runtime notes](docs/runtime-gate.md) and [provider setup](packages/providers/README.md).
- Set `BINDU_WEEKLY_TOKEN_LIMIT` on the API to a positive integer (default 4,000,000) or `unlimited`. Each account has its own rolling seven-day allowance. Profile → Settings → Usage shows rounded percentages of the weekly allowance. Provider-reported input (including cached context) and output stay server-side. Tracking starts with new calls. Calls already underway can exceed the allowance, and interrupted calls without a usage report cannot be counted.
- The composer mic records up to 30 seconds. Stop inserts editable text. Cancel before stopping to discard audio locally. In live mode the API forwards the clip to [Sarvam Dictate](https://docs.sarvam.ai/api-reference/dictate/clip) with the existing server key. Bindu does not persist audio or start a chat turn. Fixture mode returns a fixed transcript.
- Finished dictation counts toward the active bot’s weekly usage even if the draft is never sent. Convert provider-reported seconds to input equivalents using [Sarvam pay-as-you-go rates](https://docs.sarvam.ai/api/getting-started/pricing) of ₹0.50/minute and ₹13.50/million GLM 5.3 Flash input tokens, rounded up once per clip. Failed and degraded clips are free. Review these rates when pricing changes.
- To check usage against Sarvam, export `SARVAM_API_KEY` and run `BINDU_USAGE_SMOKE=1 pnpm --filter @bindu/api exec vitest run src/runtime.test.ts -t "live usage"`. This uses temporary fixture accounts and makes a paid model call. It injects a failed receipt and recovery read to verify that the reply arrives and accounting recovers without a second model call.
- To score shared memory against Sarvam, export `SARVAM_API_KEY` and run `BINDU_MEMORY_EVAL=1 pnpm --filter @bindu/api exec tsx scripts/memory-eval.ts`. It runs 27 cases (explicit saves, requests that must not be saved, recall in another bot, and background capture) on temporary fixture accounts, about 30 model calls per run. Add a category such as `capture`, or `--trials=3` to measure consistency. Replies and memory snapshots go to a temporary directory for review.
- Enable [browser tasks](packages/providers/README.md#browser-tasks-from-chat) with AgentCore and Sarvam. Try “Open https://books.toscrape.com/ and tell me the first book and price.” Select **Watch browser** in chat to inspect the page. For login, use **Take control** and **Hand back**. Sessions are recorded.
- Export the server-side `TAVILY_API_KEY` to enable [public web search](docs/web-search-options.md) for Sarvam bots.

## Product analytics

Analytics is off by default and always off in fixture mode. To enable it, export `POSTHOG_PROJECT_TOKEN` and `POSTHOG_REGION` on the API and restart it. Use the project token beginning with `phc_` from PostHog project settings and the matching Cloud region (`us` or `eu`). For a live check, create a test bot and send a test message. Look for `bot_created`, `message_sent` and a run outcome in PostHog's Activity view.

In a shared PostHog project, filter by the event property **app = bindu**. Add **environment = production** for OAuth deployments or **environment = development** for development sign-in. Use **total event counts** in Trends. Each event gets a fresh random ID, so unique users, funnels and retention are unavailable. The [event list](apps/api/src/analytics.ts) covers bot creation, messages, schedule changes, scheduled runs and run outcomes. Delivery is best effort.

The API sends the app and environment tags, event name, time, random IDs, SDK metadata and privacy settings. PostHog sees the API server's network address. Bindu excludes user IPs, account and resource IDs, prompts, responses, attachments, URLs and errors. Person profiles and geolocation are disabled. The browser runs no PostHog scripts or session replay.

## Install and enable notifications

Open Bindu over HTTPS or on localhost. Install it from the browser menu, or use **Share → Add to Home Screen** on iPhone or iPad (iOS 16.4 or later). On iOS, launch Bindu from the new icon before signing in. Choose **Profile → Settings → Notifications → Turn on notifications** and allow the prompt. Signing out removes this browser’s subscription. Other devices keep their own subscriptions.

Alerts open the bot conversation and omit chat content. Bindu sends them for questions, approvals, scheduled results, replies and failed or interrupted tasks. A focused chat can suppress the alert during a short delay. When offline, reopening a conversation shows a reconnect page. Private conversations are never cached by the service worker.

Fixture mode creates a local signing key under the Rivet storage directory. For other environments, set the API-only `BINDU_VAPID_PRIVATE_KEY` as described in the [deployment guide](deploy/README.md). Without it, chat and installation still work.

To check end-to-end delivery locally, use `pnpm dev:fixture`, enable notifications, send `/approve Review this draft` and immediately switch away from the chat. Expect a generic approval alert. Open it to review the pending request, then turn notifications off. Keep the browser running when testing Chrome on macOS.

## Tech stack

- **Web** · Next.js, React, TypeScript, Tailwind CSS, and Streamdown
- **Agent** · Rivet Actors, Pi Durable, and Sarvam GLM 5.3 Flash
- **Sign-in and tools** · Supabase Auth, Playwright, AWS AgentCore Browser, and Composio managed apps
- **Deployment** · Docker Compose, Caddy, and AWS

## What’s upcoming

- Deployed checks for OAuth, browser recordings, and recovery after a host restart.
- Slack and Discord channels.

[Implementation plan](PLAN.md) · [Deployment guide](deploy/README.md)
