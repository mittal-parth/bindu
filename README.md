# Bindu

A web-first personal assistant with persistent conversations, durable run events,
scheduled work, approval-gated connected accounts and browser takeover.

See [PLAN.md](PLAN.md) for the implementation plan and release gates.

## Local fixture development

Use Node 24 and the pnpm version pinned in the root package manifest.

```sh
pnpm install --frozen-lockfile
pnpm --filter @bindu/providers exec playwright install chromium
pnpm dev:fixture
```

Open `http://localhost:3000`. The explicit fixture mode supplies two isolated
test identities and credential-free model, account and browser providers.
The local API listens on port 3001. Fixture identity tokens are intentionally
not secrets and must never be deployed to a public origin.

For real development authentication, configure the Supabase URL and publishable
key, a pre-created email/password test user, and the provider settings listed
in [.env.example](.env.example). Pass the settings as environment variables to
the processes (or load an untracked local environment file before starting).
Do not commit credentials.

## Checks

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:integration
pnpm test:browser
```

The fixture suite does not require paid provider credentials. For container-based
local checks, run `bash deploy/smoke-local.sh`; Compose routes web and
authenticated API traffic through Caddy on localhost.

## Live model development

The selected harness is Pi Durable (1.7.0) with Sarvam's `glm5.3`.
To run it locally with the development/fixture identity and safe, bot-scoped
schedule tools, set `BINDU_MODEL_PROVIDER=sarvam` and provide
`SARVAM_API_KEY`; keep the other settings appropriate for local development.
Run `pnpm dev` (not `pnpm dev:fixture`, which deliberately selects all fixtures).
This mode makes paid model requests.

See [the runtime gate](docs/runtime-gate.md) for the exact smoke commands,
recovery boundaries and model verification results. See the
[deployment runbook](deploy/README.md) for AWS and production release gates.

Native AgentCore and Composio provider integration, real Supabase sign-in,
and production storage and host recovery are not verified by the fixture stack.
Do not treat the local pilot as a verified production deployment.
