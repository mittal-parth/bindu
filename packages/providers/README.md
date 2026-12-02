# Browser and connected-account fixtures

This package is the credential-free, end-to-end provider boundary for Bindu's local pilot. It uses a real Chromium browser on a deliberately fixed loopback fixture site; it cannot navigate to arbitrary destinations. The browser has no general-purpose shell or unrestricted network tools.

## Run the checks

From the monorepo root, install workspace dependencies and Chromium, then run:

```sh
pnpm --filter @bindu/providers exec playwright install --with-deps chromium
pnpm --filter @bindu/providers typecheck
pnpm --filter @bindu/providers test
```

A system Chromium at `/usr/bin/chromium` is used automatically; if installed elsewhere set `BINDU_CHROMIUM_PATH`. Playwright is pinned to 1.65.2. The checks passed locally on Node 24.22.3 and Debian Chromium 156.0.8078.79.

## Backend integration

Create a single router instance in the API with `createProviderRouter()`. Call `handle(ownerId, request, context)` only after the API verifies authentication and resolves the stable owner ID. When starting a browser, the API must verify that the bot and run belong to the caller before passing `{ runId }`. Non-provider routes return `null`. On shutdown, await `close()`.

| HTTP route (under `/api/bindu`) | Response |
| --- | --- |
| POST `/bots/:botId/runs/:runId/browser` | BrowserSession |
| GET `/browser/:id` | BrowserSession |
| POST `/browser/:id/takeover` | BrowserSession |
| POST `/browser/:id/fixture-sign-in` | BrowserSession (requires takeover) |
| POST `/browser/:id/hand-back` | BrowserSession |
| GET `/browser/:id/live-view` | Private PNG snapshot |
| POST `/browser/:id/screenshot` | Artifact |
| POST `/browser/:id/close` | BrowserSession and replay Artifact |
| GET `/artifacts/:id` | Private artifact bytes |
| GET `/connections` | Connection[] |
| POST `/connections/connect` | Connection |
| GET `/connections/:id/read` | Inbox preview and fixture drafts |
| POST `/connections/:id/drafts` | DraftApproval (requires operationId, subject, body) |
| POST `/connections/approvals/:id` | DraftApproval (decision: approve or deny) |
| POST `/connections/:id/revoke` | Revoked Connection |

All authenticated media requests return private no-store responses. The replay format here is JSON with timestamped base64 PNG frames, **not** a native AgentCore recording or a downloadable video. The Live View is a PNG snapshot of the fixture and supports the specific fixture sign-in control, not full remote desktop interaction.

A single backend process owns the fixture's active session locks and connection transactions. Starting a second writable session for one owner returns conflict. Actions are serialized with takeover; automation and screenshots are rejected while the human holds the browser. Closing or handing back explicitly saves the profile; session expiry discards unsaved changes. Browser profile state, replay/screenshot data, and connected account approval/draft records use private local files with atomic replacement (set `BINDU_PROVIDER_DATA_DIR` to configure persistent storage; defaults to `.rivet/provider-data`). Active browser objects and locks are intentionally process-local, while private session metadata is persisted; a previously active session becomes explicitly expired after restart. This fixture is not a distributed locking or production browser solution.

Draft creation is the only mutation; it requires a positive explicit approval. The simulated mutation and receipt are committed in one local write, which is not a substitute for reconciling ambiguous external service writes. A repeated operation ID cannot create another draft. Revocation makes earlier pending approvals stale.

## Live acceptance gates

- **AgentCore:** blocked pending a staging role, AWS endpoint access, Browser tool ID and encrypted private recording bucket. Before enabling `BINDU_BROWSER_PROVIDER=agentcore`, verify actual start/stop, owner-only short-lived Live View URL, exclusive profile use, sign-in takeover, explicit profile save/reload, screenshot and actual recording replay against staging. Document cleanup, expiration, cross-user isolation and the IAM policy. This build returns 503 for non-local mode instead of silently substituting the fixture.

No live external resources or external account mutations were performed by these checks.

## Gmail via Composio

Set `BINDU_TOOL_PROVIDER=composio` and supply a server-side Composio project key. The project key needs access to create a Gmail session and Connect Link, verify and revoke connected accounts, and invoke account-scoped Proxy Execute. Bindu derives the Composio user ID from the verified Supabase identity. The Gmail identity is chosen during the Connect Link consent flow.

From **Connections**, choose **Connect Gmail**, open **Authorize Gmail**, then return to Bindu and choose **Check connection**. A verified connection can list five inbox subjects and snippets. In chat it can stage one unsent Gmail draft per turn. The approval card shows the exact subject and body. Only an approval from the same owner and run can create it. If Gmail does not confirm a write, Bindu shows an interrupted result and asks the user to check Gmail Drafts before starting a new request.

The mocked provider suite checks owner binding, connection reuse after restart, denial, stale approvals, and loss of response after a write. For live acceptance, connect the approved mailbox, ask the bot to summarize the inbox, deny one draft, approve a separately requested draft and confirm it appears exactly once in Gmail Drafts. Use a second Bindu identity to check that the mailbox and approval are inaccessible. The live check requires interactive Gmail consent.
