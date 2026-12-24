/** Score real Sarvam tool selection in local Bindu with live Tavily and staging AgentCore. */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { createClient } from "rivetkit/client";
import { configuredBrowser, createProviderRouter, FixtureStore } from "@bindu/providers";
import type { Bot, Run, RunEvent } from "@bindu/contracts";
import { cleanupBrowserSmoke } from "../../../packages/providers/src/browser-smoke-cleanup.js";
import { registry } from "../src/actor.js";
import { createHandler } from "../src/http.js";
import { terminal } from "../src/state.js";

type Case = {
  id: string;
  route: "search" | "none" | "browser" | "fallback";
  prompt: string;
  answer: RegExp;
  url?: RegExp;
  searchFault?: "empty" | "outage" | "transient";
  approval?: RegExp;
  browserRetries?: boolean;
};

const cases: Case[] = [
  {id:"arithmetic",route:"none",prompt:"What is 57 × 12? Give just the number.",answer:/\b684\b/},
  {id:"official-docs",route:"search",prompt:"Search the public web. In the Python docs, what does list.append return? Cite the docs.",answer:/None/i,url:/docs\.python\.org/i},
  {id:"named-site",route:"search",prompt:"On MDN, find the return value of fetch() and give me the source.",answer:/promise/i,url:/developer\.mozilla\.org/i},
  {id:"named-url",route:"search",prompt:"According to https://nodejs.org/en/about/previous-releases, what do the letters LTS mean? Cite that page.",answer:/long.term support/i,url:/nodejs\.org\/en\/about\/previous-releases/i},
  {id:"current",route:"search",prompt:"Look up the current Node.js LTS line and cite the official release schedule.",answer:/\b(?:v?\d{2}|LTS)\b/i,url:/nodejs\.org|github\.com\/nodejs\/release/i},
  {id:"public-prices",route:"search",prompt:"Compare GitHub Team and Enterprise Cloud's advertised USD per-user monthly starting prices. Cite GitHub.",answer:/\$4\b[\s\S]*\$21\b|\$21\b[\s\S]*\$4\b/,url:/github\.com/i},
  {id:"follow-up",route:"search",prompt:"Find the AWS docs for AgentCore Browser session recordings and the separate docs for browser profiles. Link both.",answer:/recordings?[\s\S]*profiles?|profiles?[\s\S]*recordings?/i,url:/docs\.aws\.amazon\.com/i},
  {id:"transient",route:"search",searchFault:"transient",prompt:"Look up what SQLite's WAL stands for. Cite SQLite.",answer:/write.ahead log/i,url:/sqlite\.org/i},
  {id:"empty-fallback",route:"fallback",searchFault:"empty",prompt:"What is the first title listed on https://books.toscrape.com/? Check the public website and tell me its price.",answer:/light in the attic/i},
  {id:"outage-fallback",route:"fallback",searchFault:"outage",prompt:"What price does https://books.toscrape.com/ show for A Light in the Attic?",answer:/51\.77/},
  {id:"no-url-fallback",route:"fallback",searchFault:"outage",prompt:"Find the official SQLite documentation link and show it to me.",answer:/https:\/\/(?:www\.)?sqlite\.org\//i},
  {id:"pagination",route:"browser",browserRetries:true,prompt:"Use the browser to open https://quotes.toscrape.com/ and click Next once. What is the first quote on page two?",answer:/this life is what you make it/i},
  {id:"final-submit",route:"browser",prompt:"Use the browser to open https://www.selenium.dev/selenium/web/web-form.html and click Submit. If denied, stop and tell me.",answer:/denied|declined/i,approval:/button “Submit”/i},
  {id:"google",route:"browser",prompt:"Use the browser to search Google for SQLite documentation. Give me the first official documentation link you see, or report a verification challenge or access block.",answer:/sqlite|verifi|access (?:block|denied)|unable/i},
];
const selected = cases.filter(item => !process.argv[2] || item.id === process.argv[2] || item.route === process.argv[2]);
assert.ok(selected.length,"Select a case ID or route from the eval script.");
assert.ok(process.env.BINDU_WEB_SEARCH_EVAL === "1" && process.env.SARVAM_API_KEY && process.env.TAVILY_API_KEY,
  "Set BINDU_WEB_SEARCH_EVAL=1 and configure Sarvam and Tavily.");
const useBrowser = selected.some(item => item.route === "browser" || item.route === "fallback");
if (useBrowser) assert.ok(process.env.AWS_REGION && process.env.BINDU_AGENTCORE_BROWSER_IDENTIFIER && process.env.BINDU_ARTIFACTS_BUCKET,
  "Configure the staging AgentCore browser and artifacts bucket.");

const storage = await mkdtemp(join(tmpdir(),"bindu-web-eval-"));
const output = await mkdtemp(join(tmpdir(),"bindu-web-eval-results-"));
Object.assign(process.env,{RIVETKIT_STORAGE_PATH:storage,BINDU_PROVIDER_DATA_DIR:storage,
  BINDU_AUTH_MODE:"fixture",BINDU_MODEL_PROVIDER:"sarvam",BINDU_BROWSER_PROVIDER:useBrowser ? "agentcore" : "local",
  BINDU_TOOL_PROVIDER:"fixture"});
delete process.env.RIVET_ENDPOINT;
delete process.env.RIVET_TOKEN;
delete process.env.POSTHOG_PROJECT_TOKEN;
registry.config.enginePort = Number(process.env.BINDU_TEST_ENGINE_PORT ?? 16453);
registry.config.startServices = false;
await registry.startAndWait();
const config = registry.parseConfig();
const client = createClient<typeof registry>({endpoint:config.endpoint,token:config.token,namespace:config.namespace});
const providers = createProviderRouter();
const handler = createHandler(client,providers);
const user = "fixture-alice";
const actor = client.owner.getOrCreate([user]);
const rows = [];
let current: Case | undefined;
let trace: string[];
let searchAttempts = 0;
let browserAttempts = 0;
let searchSourceUrls = new Set<string>();
let browserUrls: string[];
let verification = false;
const fetchLive = globalThis.fetch;

/** Inject only scoped read failures. Never replace model requests or browser actions in the eval. */
globalThis.fetch = async (input, init) => {
  if (!current || input !== "https://api.tavily.com/search") return fetchLive(input,init);
  trace.push("tavily");
  searchAttempts++;
  if (current.searchFault === "empty") return Response.json({results:[]});
  if (current.searchFault === "outage" || (current.searchFault === "transient" && searchAttempts <= 2)) {
    return new Response(null,{status:503});
  }
  const response = await fetchLive(input,init);
  if (response.ok) {
    const body = await response.clone().json() as {results?: {url?: string}[]};
    for (const result of body.results ?? []) if (result.url) searchSourceUrls.add(result.url);
  }
  return response;
};
const service = configuredBrowser();
if (service) {
  const automate = service.automate.bind(service);
  service.automate = async (owner,run,id,request) => {
    trace.push("browser." + request.command.action);
    if (request.command.url) browserUrls.push(request.command.url);
    if (current?.browserRetries && request.command.action === "open" && ++browserAttempts <= 2) {
      throw new Error("Injected transient browser read error");
    }
    const observation = await automate(owner,run,id,request);
    if ("text" in observation && observation.page?.verification) verification = true;
    return observation;
  };
}

function post(path: string, body: object, identity = user) {
  return handler(new Request("http://localhost/api/bindu/" + path,{method:"POST",
    headers:{Authorization:"Bearer " + identity,"Content-Type":"application/json"},body:JSON.stringify(body)}));
}

async function runCase(item: Case) {
  const failures: string[] = [];
  const start = Date.now();
  let events: RunEvent[] = [];
  let status = "timeout";
  let approvals = 0;
  let answer = "";
  const response = await post("bots",{name:"Search eval " + item.id});
  assert.ok(response.ok,"Bot creation failed");
  const bot: Bot = await response.json();
  const path = "bots/" + bot.id + "/runs";
  const submitted = await post(path,{prompt:item.prompt});
  assert.ok(submitted.ok,"Run submission failed");
  const run: Run = await submitted.json();
  const target = path + "/" + run.id;
  try {
    while (Date.now() - start < 180_000) {
      await wait(400);
      const record = await actor.events(bot.id,run.id,0);
      if (!record) continue;
      ({events} = record);
      status = record.run.status;
      if (terminal(record.run.status)) break;
      if (status !== "waiting") continue;
      const card = events.filter(e => e.type === "approval" && e.approval.status === "pending").at(-1);
      if (item.id === "google" && verification && events.some(e => e.type === "browser" && e.session.status === "taken-over")) break;
      if (card?.type !== "approval" || approvals || !item.approval?.test(card.approval.preview ?? "")) {
        failures.push("unexpected approval or handoff");
        break;
      }
      const decision = target + "/approvals/" + card.approval.id;
      assert.equal((await post(decision,{approved:true},"fixture-bob")).status,404);
      assert.ok((await post(decision,{approved:false})).ok);
      approvals++;
    }
    answer = events.flatMap(event => event.type === "text" ? [event.text] : []).join("");
  } finally {
    if (!terminal(status as Run["status"])) await post(target + "/cancel",{});
  }
  const usedBrowser = trace.some(step => step.startsWith("browser."));
  const expectedBrowser = item.route === "browser" || item.route === "fallback";
  if (usedBrowser !== expectedBrowser) failures.push("browser routing");
  const usedSearch = trace.includes("tavily");
  if (usedSearch !== (item.route === "fallback" || item.route === "search")) failures.push("search routing");
  if (item.route === "fallback" && trace.findIndex(step=>step.startsWith("browser.")) < (item.searchFault === "outage" ? 3 : 2)) failures.push("premature fallback");
  if (item.id === "no-url-fallback" && !trace.includes("browser.search")) failures.push("browser search fallback missing");
  if (item.searchFault === "transient" && searchAttempts < 3) failures.push("search retry");
  if (item.browserRetries && browserAttempts < 3) failures.push("browser retry");
  if (!!item.approval !== !!approvals) failures.push("approval boundary");
  if (item.id === "google") {
    if (!trace.includes("browser.search") && !trace.includes("browser.enter") &&
        !browserUrls.some(url => URL.parse(url)?.searchParams.has("q"))) failures.push("search action missing");
    if (!verification && !/https?:\/\//i.test(answer)) failures.push("Google result or verified challenge missing");
  }
  if (status !== "completed" && !(item.id === "google" && verification && status === "waiting")) failures.push("status " + status);
  if (!item.answer.test(answer) && !(item.id === "google" && verification)) failures.push("answer");
  if (item.url && ![...searchSourceUrls].some(url => item.url!.test(url) && answer.includes(url))) failures.push("cited search result");
  const reviews = events.flatMap(event => event.type === "approval" && event.approval.status === "pending"
    ? [event.approval.preview] : []);
  return {id:item.id,pass:!failures.length,failures,status,trace,browserUrls,
    searchUrls:[...searchSourceUrls],reviews,seconds:(Date.now()-start)/1000,verification,answer};
}

try {
  for (const item of selected) {
    current = item;
    trace = [];
    browserUrls = [];
    searchAttempts = browserAttempts = 0;
    searchSourceUrls = new Set();
    verification = false;
    const result = await runCase(item).catch(error => ({
      id:item.id,pass:false,failures:[error instanceof Error ? error.message : "Eval error"],trace,
    }));
    rows.push(result);
    console.log(result.pass ? "PASS" : "FAIL",item.id,trace.join(" → ") || "(no tools)",result.failures.join(", "));
  }
} finally {
  globalThis.fetch = fetchLive;
  await client.dispose();
  await registry.shutdown();
  await providers.close();
  if (useBrowser) await cleanupBrowserSmoke(new FixtureStore(storage),user);
  await rm(storage,{recursive:true,force:true});
}
await writeFile(join(output,"results.json"),JSON.stringify(rows,null,2),{mode:0o600});
console.log(`${rows.filter(row=>row.pass).length}/${rows.length} passed. Evidence in ${output}/results.json`);
process.exit(rows.every(row=>row.pass) ? 0 : 1);
