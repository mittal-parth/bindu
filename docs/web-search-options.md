# Browser-free web search for Bindu

Use Tavily Basic through a `web_search` tool registered in Bindu’s existing Pi Durable harness. The Bindu backend can call Tavily over HTTPS with a server-side key, and GLM-5.3 can use the returned public sources in its answer. Tavily explicitly permits storing and replaying search results, which fits Bindu’s durable conversations. [Bindu tool registry](../apps/api/src/pi.ts) · [Rivet custom tools](https://rivet.dev/guides/agent-custom-tools/) · [Tavily storage guidance](https://help.tavily.com/articles/1612400809-storing-caching-retaining-output)

## What the current stack provides

- **Pi Durable 1.7.0.** The bundled coding tools are `read`, `write`, `edit`, and `bash`. The optional `tool_search` extension finds and exposes tools already registered with `deferred: true`. Public web search needs its own tool implementation, which Bindu can register with `defineTool` and `defineExtension` as it does with scheduling and Gmail. [Pinned dependency](../apps/api/package.json) · [Pi Durable tools and discovery](https://github.com/earendil-works/pi/blob/v1.7.0/packages/durable/README.md#tools) · [Bindu tool registry](../apps/api/src/pi.ts)
- **Pi coding-agent packages.** CLI extensions use `pi.registerTool()` in the coding agent. A search package written for that API would need an adapter or a separate Pi Durable implementation to run in Bindu’s registry. [Pi coding-agent extension API](https://github.com/earendil-works/pi/blob/v1.7.0/packages/coding-agent/docs/extensions.md) · [Pi Durable extension API](https://github.com/earendil-works/pi/blob/v1.7.0/packages/durable/README.md#extensions)
- **Sarvam GLM-5.3.** Sarvam supports calling application-defined tools. Its v2 migration guide explicitly tells applications to run web search themselves and remove OpenRouter’s `plugins` and `:online` options. Bindu’s existing `openai-completions` adapter can keep using `glm5.3`. [GLM-5.3 model reference](https://docs.sarvam.ai/api/token-factory/models/glm-5-3) · [Sarvam migration guide](https://docs.sarvam.ai/api/token-factory/migrations/from-openrouter/chat-completion) · [Bindu Sarvam adapter](../apps/api/src/sarvam.ts)

## Search providers

- **Tavily Basic.** A direct `POST /search` returns source titles, URLs, and relevant excerpts. Tavily lists 1,000 free credits per month, one credit per Basic request, and $0.008 per pay-as-you-go credit ($8 per 1,000 Basic requests). Its guidance allows long-term transcript storage and replay of results, subject to the original publishers’ rights. Tavily Extract can retrieve a specific page’s text if the search excerpts prove insufficient. [Search API](https://docs.tavily.com/documentation/api-reference/endpoint/search) · [Pricing](https://docs.tavily.com/documentation/api-credits) · [Storage guidance](https://help.tavily.com/articles/1612400809-storing-caching-retaining-output) · [Extract API](https://docs.tavily.com/documentation/api-reference/endpoint/extract)
- **Brave Search API.** Web Search returns results from Brave’s own index and supports country, language, and freshness controls. Brave lists $5 per 1,000 Search requests and $5 in monthly free credits. Its standard terms limit storing search results to transient operational storage. Pi Durable writes tool results to the conversation transcript, so Bindu would need agreement from Brave covering its intended retention before returning Brave search results in that transcript. [Brave Web Search](https://api-dashboard.search.brave.com/documentation/services/web-search) · [Brave Search pricing](https://brave.com/search/api/) · [Brave terms](https://api-dashboard.search.brave.com/documentation/resources/terms-of-service) · [Pi transcript entries](https://github.com/earendil-works/pi/blob/v1.7.0/packages/durable/README.md#concepts)

## Search and browser routing

With `TAVILY_API_KEY` set, public research starts with `web_search`, including
lookups that name a site or link. The optional `domains` filter targets the
requested sites. If the first result leaves a gap, Pi should refine the query.
The browser tool checks the current turn's durable transcript for two distinct
completed searches or a provider failure before starting a public research
session. Tasks that need a screen or a signed-in account can open AgentCore
directly. If public fallback has no usable URL and the user did not name a site,
Bindu can search a fixed public search engine using a literal phrase from the
request. [Tool registry](../apps/api/src/pi.ts) · [Routing and search implementation](../apps/api/src/web-search.ts)

Tavily Basic returns up to five unique sources with bounded excerpts. Transient
failures can retry within a 12-second deadline. A restart before Pi commits a
result can repeat a request. AgentCore read operations also retry transient
failures. Bindu navigates to verified public search destinations and follows
routine links without approval. Final submissions and ambiguous controls can
require approval. Recognized human verification pauses site interaction and
offers browser takeover when the task needs that site. [Tavily Search options](https://docs.tavily.com/documentation/api-reference/endpoint/search) · [Pi tool replay](https://github.com/earendil-works/pi/blob/v1.7.0/packages/durable/README.md#tools)

The [competitor review](web-search-competitors.md) compares published search,
browser control and approval behavior across five products.

## Run the evaluations

Set `BINDU_MODEL_PROVIDER=sarvam` and export server-side `SARVAM_API_KEY` and `TAVILY_API_KEY`. Start the development app against a persistent Rivet store and ask a bot to search the public web for the Node.js release schedule and cite its sources. Check that the answer links to the sources it used. Restart the API with the same store, then ask the same bot to repeat the source links from the previous search. Check that the reply uses the same links and the original answer still appears in chat. Fixture bots bypass Pi. [Bindu actor routing](../apps/api/src/actor.ts) · [Runtime smoke checks](runtime-gate.md#repeatable-checks)

The [credential-free tests](../apps/api/src/web-search.test.ts) cover durable
sources, search-before-browser, duplicate queries, distinct refinements, and
transient failures. The [opt-in live eval](../apps/api/scripts/web-search-eval.ts)
runs the local Bindu API and Rivet with Sarvam, Tavily and staging AgentCore. It
scores route, answer, citations, retries and approval behavior. It uses
synthetic owner state and public prompts, and writes evidence to a temporary
directory. For browser cases set `AWS_REGION`, `BINDU_AGENTCORE_BROWSER_IDENTIFIER`,
and `BINDU_ARTIFACTS_BUCKET` for a staging browser.

```sh
cd apps/api
BINDU_WEB_SEARCH_EVAL=1 node --env-file=../../.env --import tsx scripts/web-search-eval.ts
```

Pass `search`, `browser`, `fallback` or a case ID to run a subset. The search-only
subset needs Sarvam and Tavily credentials. Set `BINDU_TEST_ENGINE_PORT` to a
free local port when the default port is already in use.

The runtime integration suite holds one bot's Tavily response while a second
bot under the same account completes. The fixture cases cover a normal reply
and a second web search. A follow-up in the first chat stays queued until its
search finishes. Run the live version from `apps/api` with local credentials:

```sh
NODE_USE_ENV_PROXY=1 BINDU_SMOKE_SEARCH_CONCURRENCY=1 node --env-file=../../.env node_modules/vitest/vitest.mjs run src/runtime.test.ts -t 'waits on live web search'
```

## Local verification on December 24, 2026

All 13 cases met their routing, answer and approval checks with live Sarvam,
Tavily and staging AgentCore. The strict score was **10/13** because three
answers cited publisher URLs that differed from the indexed URLs by a redundant
slash, a fragment or referral parameters. The indexed and cited URLs pointed
to the same official pages in those cases. [Python documentation](https://docs.python.org/3.12/c-api/list.html) · [MDN fetch reference](https://developer.mozilla.org/en-US/docs/Web/API/Window/fetch) · [GitHub pricing](https://github.com/pricing)

- Seven public lookups used Tavily without launching AgentCore. A standalone
  arithmetic request used neither tool.
- Both fallback cases opened the requested site without approval after injected
  search gaps or provider errors. A separate no-URL outage case used Google
  in AgentCore and returned the official SQLite documentation link without
  approval. The retry cases recovered after two injected read failures.
- The live Google search returned a SQLite documentation link without an
  approval. The live form submission paused for approval and stopped on denial.
  The Chromium provider tests cover the verification challenge state.
