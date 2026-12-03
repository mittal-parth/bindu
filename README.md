# Bindu

Bindu is a personal AI assistant that keeps working after you close the tab.

## Why build it?

- Give an assistant recurring work, like a morning brief, without asking every day.
- Pick up where you left off and step in when a task needs your help.

## Features

- Create bots with their own instructions, chat history, and schedules.
- Read streaming replies with Markdown, including links, lists, tables, and code.
- Search the public web and get links to sources when Tavily is configured.
- Ask a bot to schedule work in chat. Pause or resume it from the schedule panel.
- Connect Gmail, read inbox previews, and approve drafts before they’re created.
- Watch a browser session, take control, and view screenshots or replays.
- Reopen chat to see updates from runs that kept going in the background.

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

- Open [localhost:3000](http://localhost:3000) and pick a test account. This mode uses demo data and needs no API keys.
- For live development sign-in, export the Supabase settings from [.env.example](.env.example), use a pre-created email/password account, and run `pnpm dev`.
- To use the live model, set `BINDU_MODEL_PROVIDER=sarvam` and export `SARVAM_API_KEY`. See the [runtime notes](docs/runtime-gate.md) and [provider setup](packages/providers/README.md).
- Export the server-side `TAVILY_API_KEY` to enable [public web search](docs/web-search-options.md) for Sarvam bots.

## Tech stack

- **Web** · Next.js, React, TypeScript, Tailwind CSS, and Streamdown
- **Agent** · Rivet Actors, Pi Durable, and Sarvam GLM 5.3
- **Sign-in and tools** · Supabase Auth, Playwright, AWS AgentCore Browser, and Composio Gmail
- **Deployment** · Docker Compose, Caddy, and AWS

## What’s upcoming

- Deployed checks for OAuth, browser recordings, and recovery after a host restart.
- Slack and Discord channels.

[Implementation plan](PLAN.md) · [Deployment guide](deploy/README.md)
