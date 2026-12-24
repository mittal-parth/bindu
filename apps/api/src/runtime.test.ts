import * as analytics from "./analytics.js";
import * as scheduling from "./schedules.js";
import sharp from "sharp";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createClient } from "rivetkit/client";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai";
import * as metering from "./usage.js";
import * as pi from "./pi.js";
import * as sarvam from "./sarvam.js";
import { registry } from "./actor.js";
import { createHandler } from "./http.js";
import type { Bot, ChatPage, Run, ReplyTarget, RunEvent, Schedule, PlanUsage } from "@bindu/contracts";

// Never contact a push provider from the local actor suite.
vi.mock("web-push", async importOriginal => ({
  ...await importOriginal<typeof import("web-push")>(), sendNotification: vi.fn(),
}));

let client: ReturnType<typeof createClient<typeof registry>>;
let handler: ReturnType<typeof createHandler>;
let storage: string;

beforeAll(async () => {
  storage = await mkdtemp(join(tmpdir(),"bindu-actor-test-"));
  process.env.RIVETKIT_STORAGE_PATH = storage;
  process.env.BINDU_PROVIDER_DATA_DIR = storage;
  delete process.env.BINDU_ARTIFACTS_BUCKET;
  process.env.BINDU_AUTH_MODE = "fixture";
  process.env.BINDU_MODEL_PROVIDER = "fixture";
  delete process.env.RIVET_ENDPOINT;
  delete process.env.RIVET_TOKEN;
  registry.config.enginePort = Number(process.env.BINDU_TEST_ENGINE_PORT ?? "16420");
  registry.config.startServices = false;
  await registry.startAndWait();
  const config = registry.parseConfig();
  client = createClient<typeof registry>({endpoint:config.endpoint,token:config.token,namespace:config.namespace});
  handler = createHandler(client);
}, 30_000);

afterAll(async () => {
  await client?.dispose();
  await registry.shutdown();
  if (storage) await rm(storage,{recursive:true,force:true});
}, 30_000);

const request = (path: string, method = "GET", body?: unknown, user = "fixture-alice", cursor?: number) => handler(new Request("http://localhost/api/bindu/"+path, {
  method, headers:{Authorization:"Bearer "+user,...(body instanceof FormData ? {} : {"Content-Type":"application/json"}),...(cursor === undefined ? {} : {"Last-Event-ID":String(cursor)})},
  ...(body===undefined?{}:{body:body instanceof FormData ? body : JSON.stringify(body)}),
}));
const parsed = async <T>(response: Response): Promise<T> => {
  expect(response.ok).toBeTruthy();
  return await response.json() as T;
};
const events = async (response: Response) => {
  expect(response.ok).toBeTruthy();
  return (await response.text()).split("\n").filter(line=>line.startsWith("data: ")).map(line=>JSON.parse(line.slice(6)) as RunEvent);
};
const replyText = (record: RunEvent[]) => record.filter(event => event.type === "text").map(event => event.text).join("");

/** Hold the search tool open while both bots' replies are read through the chat API. */
async function checkSearchConcurrency(live: boolean, peerUsesSearch = false) {
  const searchPrompt = "Search the public web for the official SQLite documentation link.";
  const independentReply = "INDEPENDENT-REPLY";
  let markStarted!: () => void;
  let releaseSearch!: () => void;
  const searchStarted = new Promise<void>(resolve => { markStarted = resolve; });
  const searchReleased = new Promise<void>(resolve => { releaseSearch = resolve; });
  const fetchLive = globalThis.fetch;
  let searchRequests = 0;
  vi.stubGlobal("fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (input !== "https://api.tavily.com/search") return fetchLive(input, init);
    const hold = ++searchRequests === 1;
    const response = live ? await fetchLive(input, init) : Response.json({results: []});
    if (!hold) return response;
    // Buffer the completed provider response so the deliberate pause only
    // holds up this tool, even after the provider request's deadline passes.
    const body = await response.text();
    markStarted();
    await searchReleased;
    return new Response(body, {status: response.status, headers: response.headers});
  });
  vi.stubEnv("BINDU_MODEL_PROVIDER", "sarvam");
  vi.stubEnv("BINDU_BROWSER_PROVIDER", "local");
  vi.stubEnv("BINDU_TOOL_PROVIDER", "fixture");
  vi.stubEnv("BINDU_WEEKLY_TOKEN_LIMIT", "unlimited");
  if (!live) vi.stubEnv("TAVILY_API_KEY", "fixture");
  const faux = fauxProvider({provider: sarvam.flash.provider, models: [{id: sarvam.flash.modelId}]});
  const models = createModels();
  models.setProvider(faux.provider);
  using _provider = live ? undefined : vi.spyOn(sarvam, "sarvamModels").mockReturnValue(models);
  const finish: FauxResponseFactory = context => {
    const user = context.messages.filter(message => message.role === "user").at(-1);
    return fauxAssistantMessage(user?.content === searchPrompt ? "Search complete." : independentReply);
  };
  const search = (query: string) =>
    fauxAssistantMessage(fauxToolCall("web_search", {query}), {stopReason: "toolUse"});
  faux.setResponses([
    search("SQLite documentation"),
    ...(peerUsesSearch ? [search("PostgreSQL documentation")] : []),
    finish, finish, finish,
  ]);
  try {
    const first = await parsed<Bot>(await request("bots", "POST", {name: "Search concurrency"}));
    const second = await parsed<Bot>(await request("bots", "POST", {name: "Independent chat"}));
    const start = (bot: Bot, prompt: string) => request(`bots/${bot.id}/runs`, "POST", {prompt}).then(parsed<Run>);
    const searching = await start(first, searchPrompt);
    const eventPath = (run: Run) => `bots/${run.botId}/runs/${run.id}/events`;
    const firstStream = request(eventPath(searching)).then(events);
    await Promise.race([searchStarted, wait(live ? 20_000 : 3_000, undefined, {ref: false}).then(() => {
      throw new Error("The first bot did not reach web search.");
    })]);
    const followUp = await start(first, "Continue after the search");
    const independent = await start(second, peerUsesSearch
      ? "Search for PostgreSQL documentation."
      : `Reply with exactly "${independentReply}" without using any tools.`);
    const secondStream = request(eventPath(independent)).then(events);
    const actor = client.owner.getOrCreate(["fixture-alice"]);
    await expect.poll(async () => (await actor.events(second.id, independent.id, 0))?.run.status,
      {timeout: live ? 15_000 : 2_500}).toBe("completed");
    expect(replyText(await secondStream)).toContain(independentReply);
    expect(searchRequests).toBe(peerUsesSearch ? 2 : 1);
    expect((await actor.events(first.id, searching.id, 0))?.run.status).toBe("running");
    expect((await actor.events(first.id, followUp.id, 0))?.run.status).toBe("queued");
    releaseSearch();
    const searched = await firstStream;
    expect(searched.at(-1)).toMatchObject({type: "status", status: "completed"});
    expect(replyText(searched)).toMatch(live ? /https?:\/\/(?:www\.)?sqlite\.org/i : /Search complete\./);
    await expect.poll(async () => (await actor.events(first.id, followUp.id, 0))?.run.status,
      {timeout: live ? 15_000 : 2_500}).toBe("completed");
  } finally {
    releaseSearch();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
}

test("a second bot can stream a reply while the first bot is waiting on web search",
  () => checkSearchConcurrency(false), 12_000);

test("two bots can search concurrently for the same user",
  () => checkSearchConcurrency(false, true), 12_000);

test.runIf(process.env.BINDU_SMOKE_SEARCH_CONCURRENCY === "1")(
  "a second bot can stream a reply while the first bot waits on live web search", async () => {
    expect(process.env.SARVAM_API_KEY && process.env.TAVILY_API_KEY).toBeTruthy();
    await checkSearchConcurrency(true);
  }, 90_000);

test("bot avatar presets persist and reject invalid or cross-owner edits", async () => {
  const avatar = {shape:"cat",color:"#ec4899",material:"fluffy"};
  const bot = await parsed<Bot>(await request("bots","POST",{name:"Avatar test",instructions:"Keep these instructions",avatar}));
  expect(bot.avatar).toEqual(avatar);
  const changed = {shape:"rocket",color:"#1f7cf2",material:"glass"};
  expect((await request(`bots/${bot.id}`,"PATCH",{avatar:changed},"fixture-bob")).status).toBe(404);
  expect((await request(`bots/${bot.id}`,"PATCH",{avatar:{shape:"unsupported",color:"#1f7cf2"}})).status).toBe(400);
  expect((await request(`bots/${bot.id}`,"PATCH",{avatar:{shape:"cat",color:"#ffffff"}})).status).toBe(400);
  expect((await request(`bots/${bot.id}`,"PATCH",{avatar:{shape:"cat",color:"#ec4899",material:"invalid"}})).status).toBe(400);
  expect(await parsed<Bot>(await request(`bots/${bot.id}`,"PATCH",{avatar:changed}))).toMatchObject({avatar:changed,instructions:"Keep these instructions"});
  const bots = await parsed<Bot[]>(await request("bots"));
  expect(bots.find(item=>item.id===bot.id)?.avatar).toEqual(changed);
  const legacy = await parsed<Bot>(await request("bots","POST",{name:"Legacy avatar",avatar:{shape:"cat",color:"#ec4899"}}));
  expect(legacy.avatar?.material).toBe("flat");
});

test.runIf(process.env.BINDU_SMOKE_BOT_CONSULTATIONS === "1")("live bot consults two named specialists and records their results", async () => {
  vi.stubEnv("BINDU_MODEL_PROVIDER", "sarvam");
  vi.stubEnv("BINDU_BOT_CONCURRENCY", undefined);
  try {
    const weather = await parsed<Bot>(await request("bots", "POST", {
      name: "Weather Planner", instructions: "Help people prepare for the weather conditions they provide. Give a concise, practical recommendation.",
    }));
    const transit = await parsed<Bot>(await request("bots", "POST", {name: "Transit Planner"}));
    const planner = await parsed<Bot>(await request("bots", "POST", {name: "Trip Planner"}));
    const weatherPath = `bots/${weather.id}`;
    const userInput = await parsed<Run>(await request(`${weatherPath}/runs`, "POST", {
      prompt: "For this chat, the code for our raincoat is MOSS-729. Reply with OK.",
    }));
    expect((await events(await request(`${weatherPath}/runs/${userInput.id}/events`))).at(-1)).toMatchObject({type: "status", status: "completed"});
    const path = `bots/${planner.id}/runs`;
    const run = await parsed<Run>(await request(path, "POST", {prompt: "Ask Weather Planner for the raincoat code it has in its chat and what to wear in light rain at 12°C. Ask Transit Planner for one train or bus option from Lisbon airport to the city center. Ask them at the same time and combine their advice, including the exact code."}));
    const actor = client.owner.getOrCreate(["fixture-alice"]);
    await expect.poll(async () => {
      const record = await actor.events(planner.id, run.id, 0);
      return record?.events.some(event => event.type === "consultation" && event.consultation.botId === weather.id && event.consultation.status === "running");
    }, {timeout: 45_000}).toBe(true);
    const humanFollowUp = await parsed<Run>(await request(`${weatherPath}/runs`, "POST", {
      prompt: "Which other bot just asked you about the raincoat in this chat? Give its exact name.",
    }));
    expect(humanFollowUp.status).toBe("queued");
    const all = await events(await request(`${path}/${run.id}/events`));
    expect(all.at(-1)).toMatchObject({type: "status", status: "completed"});
    const progress = all.flatMap(event => event.type === "consultation" ? [event.consultation] : []);
    expect(new Set(progress.slice(0, progress.findIndex(item => item.status === "completed")).filter(item => item.status === "running").map(item => item.botId)))
      .toEqual(new Set([weather.id, transit.id]));
    for (const bot of [weather, transit]) {
      const done = progress.find(item => item.botId === bot.id && item.status === "completed");
      expect(done).toBeDefined();
      const history = await parsed<ChatPage>(await request(`bots/${bot.id}/history`));
      const handoffs = history.runs.filter(item => item.handoff);
      expect(handoffs).toEqual([expect.objectContaining({id: done?.id, status: "completed",
        handoff: expect.objectContaining({sourceRunId: run.id, sourceBotId: planner.id, sourceBotName: planner.name}),
      })]);
      if (bot.id === weather.id) {
        expect(history.runs.map(item => item.id)).toEqual([userInput.id, done?.id, humanFollowUp.id]);
        expect(handoffs[0].prompt).not.toContain("MOSS-729");
        expect(replyText(handoffs[0].events ?? [])).toContain("MOSS-729");
      }
    }
    const reply = replyText(all);
    expect(reply).toContain("MOSS-729");
    expect(reply).toMatch(/metro|bus|subway|train/i);
    const weatherReply = await events(await request(`${weatherPath}/runs/${humanFollowUp.id}/events`));
    expect(weatherReply.at(-1)).toMatchObject({type: "status", status: "completed"});
    expect(replyText(weatherReply)).toContain("Trip Planner");
    const usage = await parsed<PlanUsage>(await request("usage"));
    expect("bots" in usage && usage.bots.map(bot => bot.id)).toEqual(expect.arrayContaining([planner.id, weather.id, transit.id]));
    const followUp = await parsed<Run>(await request(path, "POST", {prompt: "Plan my clothing and gear for a full day outdoors in steady rain and strong wind at 8–12°C."}));
    const automatic = await events(await request(`${path}/${followUp.id}/events`));
    expect(automatic.at(-1)).toMatchObject({type: "status", status: "completed"});
    expect(automatic).toContainEqual(expect.objectContaining({type: "consultation", consultation: expect.objectContaining({botId: weather.id, status: "completed"})}));
  } finally { vi.unstubAllEnvs(); }
}, 150_000);

test("native actor persists streamed events after HTTP acknowledgment and isolates users", async () => {
  const bot = await parsed<Bot>(await request("bots","POST",{name:"Integration",instructions:""}));
  const path = `bots/${bot.id}/runs`;
  const run = await parsed<Run>(await request(path,"POST",{prompt:"hello"}));
  await wait(500); // no HTTP stream or connected client while the work runs
  const all = await events(await request(`${path}/${run.id}/events`));
  expect(all.map(e=>e.type)).toEqual(["status","status","text","text","status"]);
  expect(all.filter(e=>e.type==="text").map(e=>e.text).join("")).toBe("I received your message: hello");
  expect(await parsed(await request("bots"))).toContainEqual({...bot, lastMessage:"I received your message: hello"});
  expect(await parsed(await request("bots","GET",undefined,"fixture-bob"))).not.toContainEqual(expect.objectContaining({id:bot.id}));
  const history = `bots/${bot.id}/history`;
  expect(await parsed(await request(history))).toEqual({runs:[{ ...run, status:"completed", events:all }]});
  expect(await parsed(await request(history+"?after="+run.id))).toEqual({runs:[]});
  expect((await request(history+"?before=x&after=y")).status).toBe(400);
  expect(await parsed(await request(path))).toEqual([{ ...run, status:"completed" }]);
  expect((await request(history,"GET",undefined,"fixture-bob")).status).toBe(404);
  expect(await events(await request(`${path}/${run.id}/events`,"GET",undefined,"fixture-alice",all[1].id))).toEqual(all.slice(2));
  expect((await request(`${path}/${run.id}/events`,"GET",undefined,"fixture-bob")).status).toBe(404);
  expect((await request(`${path}/${run.id}/cancel`,"POST",undefined,"fixture-bob")).status).toBe(404);
});

test("native approvals reject denial replay and cross-owner decisions", async () => {
  const bot = await parsed<Bot>(await request("bots","POST",{name:"Approvals"}));
  const path = `bots/${bot.id}/runs`;
  const run = await parsed<Run>(await request(path,"POST",{prompt:"/approve draft a test"}));
  const actor = client.owner.getOrCreate(["fixture-alice"]);
  await expect.poll(async () => (await actor.events(bot.id,run.id,0))?.run.status,{timeout:5000}).toBe("waiting");
  const list = await actor.events(bot.id,run.id,0);
  const approval = list?.events.find(e=>e.type==="approval");
  if (!approval || approval.type !== "approval") throw new Error("Missing approval");
  const approvePath = `${path}/${run.id}/approvals/${approval.approval.id}`;
  expect((await request(approvePath,"POST",{approved:true},"fixture-bob")).status).toBe(404);
  expect(await parsed(await request(approvePath,"POST",{approved:false}))).toMatchObject({status:"denied"});
  expect((await request(approvePath,"POST",{approved:true})).status).toBe(404);
  const final = await events(await request(`${path}/${run.id}/events`));
  expect(final.find(e=>e.type==="text")).toMatchObject({text:"Action denied; nothing was executed."});
});

test("English schedule request and UI toggle use the same native cron registry", async () => {
  using actions = vi.spyOn(analytics, "track");
  const bot = await parsed<Bot>(await request("bots","POST",{name:"Schedules"}));
  const path = `bots/${bot.id}`;
  const run = await parsed<Run>(await request(path+"/runs","POST",{prompt:"Send me a morning brief every day at 9 AM India time."}));
  const reply = await events(await request(path+`/runs/${run.id}/events`));
  expect(reply.find(event=>event.type==="text")).toMatchObject({text:expect.stringContaining("09:00 AM")});
  const list = await parsed<Schedule[]>(await request(path+"/schedules"));
  expect(list).toHaveLength(1);
  expect(list[0]).toMatchObject({enabled:true,timezone:"Asia/Kolkata",cron:"0 9 * * *",prompt:"Send me a morning brief"});
  const schedulePath = path+`/schedules/${list[0].id}`;
  expect(await parsed(await request(schedulePath,"PATCH",{enabled:false}))).toMatchObject({enabled:false});
  expect(await parsed(await request(schedulePath,"PATCH",{enabled:true}))).toMatchObject({enabled:true});
  expect((await request(schedulePath,"PATCH",{timezone:"Not/AZone"})).status).toBe(400);
  expect((await request(schedulePath,"PATCH",{enabled:false},"fixture-bob")).status).toBe(404);
  expect((await request(schedulePath,"DELETE")).status).toBe(204);
  expect(actions.mock.calls).toEqual([
    ["bot_created"], ["message_sent"], ["schedule_created"], ["run_completed"],
    ["schedule_paused"], ["schedule_resumed"], ["schedule_deleted"],
  ]);
});

test.runIf(process.env.BINDU_TEST_NATIVE_CRON === "1")("native cron dispatches unattended and deduplicates in the run journal",async()=>{
  const bot=await parsed<Bot>(await request("bots","POST",{name:"Unattended"}));
  const path=`bots/${bot.id}`;
  const schedule=await parsed<Schedule>(await request(path+"/schedules","POST",{cron:"* * * * *",timezone:"Asia/Kolkata",prompt:"Unattended fixture"}));
  expect(schedule.nextRunAt).toBeTruthy();
  // No application/client action until after the authoritative next occurrence.
  const due=Date.parse(schedule.nextRunAt!);
  await wait(Math.max(0,due-Date.now())+1_000);
  let runs:Run[]=[];
  await expect.poll(async()=>{
    runs=await parsed<Run[]>(await request(path+"/runs"));
    return runs.filter(run=>run.status==="completed").length;
  },{timeout:5_000}).toBe(1);
  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({prompt:"Unattended fixture"});
  expect(await parsed(await request(path+"/history"))).toMatchObject({runs:[{id:runs[0].id, scheduled:true}]});
  expect(await parsed<Schedule[]>(await request(path+"/schedules"))).toMatchObject([{lastRunId:runs[0].id}]);
  expect((await request(path+`/schedules/${schedule.id}`,"DELETE")).status).toBe(204);
},75_000);

test.runIf(process.env.BINDU_TEST_LONG_RUN === "1")("a multi-minute run completes without an SSE subscriber", async () => {
  process.env.BINDU_FIXTURE_STEP_MS = "62000";
  try {
    const bot = await parsed<Bot>(await request("bots", "POST", {name:"Long unattended run"}));
    const path = `bots/${bot.id}/runs`;
    const start = Date.now();
    const run = await parsed<Run>(await request(path, "POST", {prompt:"Background fixture"}));
    expect(Date.now() - start).toBeLessThan(5000);
    // No polling, subscribing or application activity during the multi-minute turn.
    await wait(128_000);
    const all = await events(await request(`${path}/${run.id}/events`));
    expect(all.map(event=>event.type)).toEqual(["status","status","text","text","status"]);
    expect(all.at(-1)).toMatchObject({type:"status",status:"completed"});
    expect(all.filter(event=>event.type==="text").map(event=>event.text).join("")).toBe("I received your message: Background fixture");
    expect(await events(await request(`${path}/${run.id}/events`,"GET",undefined,"fixture-alice",all[1].id))).toEqual(all.slice(2));
  } finally { delete process.env.BINDU_FIXTURE_STEP_MS; }
}, 160_000);

test.runIf(process.env.BINDU_SMOKE_SARVAM === "1")("live Pi runtime streams a tiered schedule tool turn",async()=>{
  expect(process.env.SARVAM_API_KEY).toBeTruthy();
  process.env.BINDU_MODEL_PROVIDER="sarvam";
  try {
    const bot=await parsed<Bot>(await request("bots","POST",{name:"Live gate",instructions:"Use the schedule tool only when explicitly requested."}));
    const path=`bots/${bot.id}`;
    const run=await parsed<Run>(await request(path+"/runs","POST",{
      prompt:"Please schedule a daily friendly good morning greeting for me at 9 AM Asia/Kolkata time."
    }));
    const all=await events(await request(path+`/runs/${run.id}/events`));
    expect(all.at(-1)).toMatchObject({type:"status",status:"completed"});
    expect(all.filter(event=>event.type==="text").length).toBeGreaterThan(0);
    const schedules=await parsed<Schedule[]>(await request(path+"/schedules"));
    expect(schedules).toHaveLength(1);
    expect(schedules[0]).toMatchObject({cron:"0 9 * * *",timezone:"Asia/Kolkata"});
    await request(path+`/schedules/${schedules[0].id}`,"DELETE");
    const second=await parsed<Run>(await request(path+"/runs","POST",{prompt:"Which timezone did I request in my previous message? Reply only with its name."}));
    const next=await events(await request(path+`/runs/${second.id}/events`));
    expect(next.at(-1)).toMatchObject({type:"status",status:"completed"});
    expect(next.filter(e=>e.type==="text").map(e=>e.text).join("")).toContain("Asia/Kolkata");
  } finally {process.env.BINDU_MODEL_PROVIDER="fixture";}
},120_000);

test.runIf(process.env.BINDU_SMOKE_SARVAM === "1")("live chat avoids headings and emoji across turns", async () => {
  process.env.BINDU_MODEL_PROVIDER = "sarvam";
  try {
    const bot = await parsed<Bot>(await request("bots", "POST", {name:"Travel", instructions:""}));
    const path = `bots/${bot.id}/runs`;
    for (const prompt of ["Suggest a fun two-day itinerary for Paris.", "Add three rainy day alternatives."]) {
      const run = await parsed<Run>(await request(path, "POST", {prompt}));
      const all = await events(await request(`${path}/${run.id}/events`));
      expect(all.at(-1)).toMatchObject({type:"status", status:"completed"});
      const reply = all.filter(event => event.type === "text").map(event => event.text).join("");
      expect(reply.trim()).not.toBe("");
      expect(reply).not.toMatch(/^\s*(?:#{1,6}\s|\*\*[^*]+\*\*\s*$)|\p{Extended_Pictographic}/mu);
    }
  } finally { process.env.BINDU_MODEL_PROVIDER = "fixture"; }
}, 120_000);

async function pictures(count: number, prompt = "") {
  const data = await sharp({create:{width:256,height:256,channels:3,background:"#ff0000"}}).png().toBuffer();
  const form = new FormData();
  form.append("prompt",prompt);
  for (let i=0; i<count; i++) form.append("images",new Blob([new Uint8Array(data)],{type:"image/png"}),"sample.png");
  return form;
}

test("only a message from the same conversation can be quoted with an upload", async () => {
  const bot = await parsed<Bot>(await request("bots","POST",{name:"Replies"}));
  const other = await parsed<Bot>(await request("bots","POST",{name:"Other"}));
  const path = `bots/${bot.id}/runs`;
  const source = await parsed<Run>(await request(path, "POST", {prompt:"Original"}));
  const replyTo = { runId:source.id };
  expect((await request(`bots/${other.id}/runs`, "POST", {prompt:"Reply", replyTo})).status).toBe(404);
  expect((await request(path, "POST", {prompt:"Reply", replyTo:{...replyTo, text:"Spoof"}})).status).toBe(400);
  const upload = await pictures(1);
  upload.append("replyTo", JSON.stringify(replyTo));
  const reply = await parsed<Run>(await request(path, "POST", upload));
  expect(reply.replyTo).toEqual({ ...replyTo, text:"Original" });
  expect(reply.imageIds).toHaveLength(1);
});

test.runIf(process.env.BINDU_SMOKE_SARVAM === "1")("live reply refers to the selected earlier message", async () => {
  process.env.BINDU_MODEL_PROVIDER = "sarvam";
  try {
    const bot = await parsed<Bot>(await request("bots","POST",{name:"Reply smoke"}));
    const path = `bots/${bot.id}/runs`;
    async function turn(prompt: string, replyTo?: ReplyTarget) {
      const run = await parsed<Run>(await request(path,"POST",{prompt, replyTo}));
      const journal = await events(await request(`${path}/${run.id}/events`));
      expect(journal.at(-1)).toMatchObject({type:"status", status:"completed"});
      return {run, text:journal.filter(e => e.type === "text").map(e => e.text).join("")};
    }
    const first = await turn("My color is saffron. Reply only OK.");
    await turn("My color is now blue. Reply only OK.");
    const reply = await turn("What color was in the quoted message? Reply with one word.", {runId:first.run.id});
    expect(reply.text).toMatch(/saffron/i);
  } finally { process.env.BINDU_MODEL_PROVIDER = "fixture"; }
}, 120_000);

test("image-only runs keep ten private images and reject invalid uploads",async()=>{
  const bot=await parsed<Bot>(await request("bots","POST",{name:"Pictures"}));
  const path="bots/"+bot.id;
  const run=await parsed<Run>(await request(path+"/runs","POST",await pictures(10)));
  expect(run.imageIds).toHaveLength(10);
  const image=path+"/images/"+run.imageIds![0];
  expect((await request(image)).headers.get("content-type")).toBe("image/jpeg");
  expect((await request(image,"GET",undefined,"fixture-bob")).status).toBe(404);
  expect((await request(image.replace(bot.id,"other"))).status).toBe(404);
  expect((await request(path+"/runs","POST",await pictures(11))).status).toBe(400);
  for (const [size,status] of [[50,400],[5*1024*1024+1,413]]) {
    const bad = new FormData();
    bad.append("images",new Blob([new Uint8Array(size)],{type:"image/png"}),"bad.png");
    expect((await request(path+"/runs","POST",bad)).status).toBe(status);
  }
  expect(await parsed<Run[]>(await request(path+"/runs"))).toMatchObject([{prompt:"",imageIds:run.imageIds}]);
});

test.runIf(process.env.BINDU_SMOKE_SARVAM === "1")("Flash reads an image after reopening the conversation",async()=>{
  process.env.BINDU_MODEL_PROVIDER="sarvam";
  try {
    const bot=await parsed<Bot>(await request("bots","POST",{name:"Vision"}));
    const path="bots/"+bot.id+"/runs";
    for (const [body,expected] of [
      [await pictures(10,"Reply only with OK. Do not describe these images."), /^ok[.!]?$/i],
      [{prompt:"What color were the images? Reply with a single English word."}, /^red[.!]?$/i],
      [await pictures(1), /\S/],
    ] as const) {
      const run=await parsed<Run>(await request(path,"POST",body));
      const all=await events(await request(path+"/"+run.id+"/events"));
      expect(all.at(-1)).toMatchObject({type:"status",status:"completed"});
      expect(all.filter(e=>e.type==="text").map(e=>e.text).join("").trim()).toMatch(expected);
    }
  } finally {process.env.BINDU_MODEL_PROVIDER="fixture";}
},120_000);

test("usage requires authentication and starts empty on fixture accounts", async () => {
  expect((await request("usage", "GET", undefined, "invalid")).status).toBe(401);
  expect(await parsed(await request("usage", "GET", undefined, "fixture-bob"))).toMatchObject({percent:0, bots:[], nextRecovery:null});
});

test.runIf(process.env.BINDU_USAGE_SMOKE === "1")("live usage is isolated and blocks another bot at the limit", async () => {
  process.env.BINDU_MODEL_PROVIDER = "sarvam";
  const priorLimit = process.env.BINDU_WEEKLY_TOKEN_LIMIT;
  process.env.BINDU_WEEKLY_TOKEN_LIMIT = "1";
  const bob = (path: string, method = "GET", body?: unknown) => request(path, method, body, "fixture-bob");
  async function turn(name: string) {
    const bot = await parsed<Bot>(await bob("bots", "POST", {name}));
    const path = `bots/${bot.id}/runs`;
    const run = await parsed<Run>(await bob(path, "POST", {prompt:"Say hello in one word."}));
    return events(await bob(`${path}/${run.id}/events`));
  }
  // Fail observation and the first repair read. The answer must still arrive once.
  const createMeter = metering.usageMeter;
  const observe = vi.fn((_receipt: {id:string}) => { throw new Error("simulated receipt failure"); });
  const meterSpy = vi.spyOn(metering, "usageMeter").mockImplementationOnce((...args) => ({
    ...createMeter(...args), record:observe,
  }));
  const repair = vi.spyOn(pi, "recoverUsage").mockRejectedValueOnce(new Error("simulated read failure"));
  try {
    const alice = await parsed<PlanUsage>(await request("usage"));
    const first = await turn("First");
    expect(first.at(-1)).toMatchObject({status:"completed"});
    expect(first.some(event => event.type === "text" && event.text.trim())).toBe(true);
    await expect.poll(async () => (await parsed<PlanUsage>(await bob("usage"))).percent, {timeout:10_000}).toBe(100);
    expect(observe).toHaveBeenCalledTimes(1);
    expect(repair).toHaveBeenCalledTimes(2);
    const usage = await parsed<PlanUsage>(await bob("usage"));
    expect(usage).toMatchObject({percent:100, bots:[{name:"First", percent:100}]});
    expect(JSON.stringify(usage)).not.toMatch(/"(input|output|limit|tokens)":/);
    const actor = client.owner.getOrCreate(["fixture-bob"]);
    const raw = await actor.usage();
    const [restored] = await repair.mock.results[1].value;
    expect(restored.id).toBe(observe.mock.calls[0][0].id);
    expect(raw.input).toBeGreaterThan(0);
    expect(raw.output).toBeGreaterThan(0);
    expect(await parsed(await request("usage"))).toMatchObject({percent:alice.percent});
    expect(await turn("Second")).toContainEqual(expect.objectContaining({type:"error", message:expect.stringContaining("weekly allowance")}));
    expect(await actor.usage()).toMatchObject({input:raw.input, output:raw.output});
  } finally {
    process.env.BINDU_MODEL_PROVIDER = "fixture";
    meterSpy.mockRestore();
    repair.mockRestore();
    if (priorLimit === undefined) delete process.env.BINDU_WEEKLY_TOKEN_LIMIT;
    else process.env.BINDU_WEEKLY_TOKEN_LIMIT = priorLimit;
  }
}, 90_000);

async function waitingQuestion(bot: Bot, prompt: string) {
  const run = await parsed<Run>(await request(`bots/${bot.id}/runs`, "POST", { prompt }));
  const actor = client.owner.getOrCreate(["fixture-alice"]);
  const journal = () => actor.events(bot.id, run.id, 0);
  await expect.poll(async () => (await journal())?.run.status, {timeout: 45000}).toBe("waiting");
  const event = (await journal())?.events.find(e => e.type === "question");
  if (event?.type !== "question") throw new Error("Missing question");
  const path = `bots/${bot.id}/runs/${run.id}`;
  return { path, question: event.question, url: path + "/questions/" + event.question.id };
}

test("only the owner can answer once, and a cancelled question stays closed", async () => {
  const bot = await parsed<Bot>(await request("bots", "POST", {name:"Questions"}));
  const { path, url } = await waitingQuestion(bot, "/ask Continue?");
  const yes = { choices: ["Yes"] };
  expect((await request(url, "POST", yes, "fixture-bob")).status).toBe(404);
  expect((await request(url, "POST", { approved:true })).status).toBe(400);
  for (const choices of [[], ["Yes", "No"], ["Other"]]) {
    expect((await request(url, "POST", { choices })).status).toBe(404);
  }
  expect((await request(url, "POST", yes)).ok).toBe(true);
  expect((await request(url, "POST", yes)).status).toBe(404);
  const all = await events(await request(path + "/events"));
  expect(all.filter(e => e.type === "answer")).toHaveLength(1);
  expect(all.at(-1)).toMatchObject({type:"status", status:"completed"});
  const second = await waitingQuestion(bot, "/ask Continue?");
  expect((await request(second.path + "/cancel", "POST")).ok).toBe(true);
  expect((await request(second.url, "POST", yes)).status).toBe(404);
}, 15000);

test.runIf(process.env.BINDU_SMOKE_SARVAM === "1")("live question resumes a parked Pi tool", async () => {
  process.env.BINDU_MODEL_PROVIDER = "sarvam";
  const createMeter = metering.usageMeter;
  let reported = 0;
  const spy = vi.spyOn(metering, "usageMeter").mockImplementation((...args) => {
    const meter = createMeter(...args);
    const record = meter.record;
    meter.record = receipt => {
      reported += receipt.input + receipt.output;
      record(receipt);
    };
    return meter;
  });
  try {
    const bot = await parsed<Bot>(await request("bots","POST",{name:"Question smoke"}));
    const actor = client.owner.getOrCreate(["fixture-alice"]);
    const charged = async () => (await actor.usage()).bots.find(row => row.id === bot.id)?.tokens;
    const { path, url, question } = await waitingQuestion(bot,
      "Use ask_user_question to ask if I want a summary with Yes and No choices. After I answer, repeat my answer exactly.");
    expect(question.options).toEqual(["Yes", "No"]);
    const beforeAnswer = reported;
    expect(beforeAnswer).toBeGreaterThan(0);
    expect(await charged()).toBe(beforeAnswer);
    expect((await request(url, "POST", {choices:[], custom:"violet42"})).ok).toBe(true);
    const all = await events(await request(path + "/events"));
    expect(all.at(-1)).toMatchObject({type:"status", status:"completed"});
    expect(all.filter(e => e.type === "text").map(e => e.text).join("")).toContain("violet42");
    expect(reported).toBeGreaterThan(beforeAnswer);
    expect(await charged()).toBe(reported);
  } finally {
    spy.mockRestore();
    process.env.BINDU_MODEL_PROVIDER = "fixture";
  }
}, 90000);

test("dictation charges only the owning bot before send and respects the weekly limit", async () => {
  const bot = await parsed<Bot>(await request("bots","POST",{name:"Voice"}));
  const path = "bots/" + bot.id + "/dictate";
  const form = new FormData();
  form.set("audio", new Blob(["fixture"], {type:"audio/webm"}), "clip");
  expect((await request(path,"POST",form,"invalid")).status).toBe(401);
  expect((await request(path,"POST",form,"fixture-bob")).status).toBe(404);
  expect((await request(path,"POST",new FormData())).status).toBe(400);
  const actor = client.owner.getOrCreate(["fixture-alice"]);
  const before = await actor.usage();
  vi.stubEnv("BINDU_WEEKLY_TOKEN_LIMIT", String(before.input + before.output + 1));
  try {
    expect(await parsed(await request(path,"POST",form))).toEqual({text:"Check my calendar"});
    expect((await request(path,"POST",form)).status).toBe(429);
    expect((await actor.usage()).bots.find(row => row.id === bot.id)?.tokens).toBe(1235);
    expect(await actor.runs(bot.id)).toEqual([]);
  } finally { vi.unstubAllEnvs(); }
});

test("Rivet retries a background push without a client or another bot turn", async () => {
  const { generateVAPIDKeys, sendNotification } = await import("web-push");
  const keys = generateVAPIDKeys();
  vi.stubEnv("BINDU_VAPID_PRIVATE_KEY", keys.privateKey);
  const endpoint = "https://web.push.apple.com/test";
  const subscription = { endpoint, keys: { auth: Buffer.alloc(16).toString("base64url"), p256dh: keys.publicKey } };
  const send = vi.mocked(sendNotification);
  send.mockRejectedValueOnce({statusCode:503}).mockResolvedValue({statusCode:201, headers:{}, body:""});
  try {
    expect(await parsed(await request("push"))).toEqual({publicKey:keys.publicKey});
    expect((await request("push","POST",{...subscription, endpoint:"https://localhost/test"})).status).toBe(400);
    expect((await request("push","POST",subscription)).status).toBe(204);
    expect(await parsed(await request("push/status","POST",{endpoint},"fixture-bob"))).toEqual({subscribed:false});
    expect((await request("push","DELETE",{endpoint},"fixture-bob")).status).toBe(204);
    const bot = await parsed<Bot>(await request("bots","POST",{name:"Notify"}));
    const path = "bots/"+bot.id+"/runs";
    const run = await parsed<Run>(await request(path,"POST",{prompt:"private message"}));
    await expect.poll(() => send.mock.calls.length, {timeout:22_000}).toBe(2);
    expect(send.mock.calls[0][1]).toEqual(send.mock.calls[1][1]);
    // The payload is encrypted for the device. It names the bot and carries the reply itself.
    expect(JSON.parse(send.mock.calls[0][1] as string)).toMatchObject({ title:"Notify", body:expect.stringContaining("private message") });
    expect(await parsed(await request(path))).toEqual([{...run, status:"completed"}]);
  } finally {
    await request("push","DELETE",{endpoint});
    vi.unstubAllEnvs();
    send.mockReset();
  }
}, 30_000);

test.runIf(process.env.BINDU_SMOKE_APPS === "1")("live Sarvam continues a parked app request using a simulated private connection", async () => {
  const {configuredConnections} = await import("@bindu/providers");
  vi.stubEnv("BINDU_MODEL_PROVIDER", "sarvam");
  vi.stubEnv("BINDU_TOOL_PROVIDER", "composio");
  vi.stubEnv("COMPOSIO_API_KEY", "unused");
  const service = configuredConnections()!;
  const app = {slug:"googlecalendar", name:"Google Calendar", description:"Calendar", categories:["calendar"]};
  const apps = vi.spyOn(service.catalog!, "apps").mockResolvedValue([app]);
  const list = vi.spyOn(service, "list").mockResolvedValue([]);
  try {
    const bot = await parsed<Bot>(await request("bots","POST",{name:"App smoke"}));
    const {path,url,question} = await waitingQuestion(bot,
      "Please connect my Google Calendar. After it connects say exactly calendar-ready. Do not read any events.");
    expect(question.apps).toEqual([app]);
    expect((await request(url, "POST", {choices:["Connected"]})).status).toBe(404);
    list.mockResolvedValue([{id:"calendar",app:app.slug,status:"connected"}]);
    expect((await request(url, "POST", {choices:["Connected"]},"fixture-bob")).status).toBe(404);
    expect((await request(url, "POST", {choices:["Connected"]})).ok).toBe(true);
    const journal = await events(await request(path + "/events"));
    expect(journal.filter(e => e.type === "answer")).toHaveLength(1);
    expect(journal.at(-1)).toMatchObject({type:"status",status:"completed"});
    expect(journal.filter(e => e.type === "text").map(e => e.text).join("")).toContain("calendar-ready");
  } finally {
    list.mockRestore();
    apps.mockRestore();
    vi.unstubAllEnvs();
  }
}, 90000);

test.runIf(process.env.BINDU_SMOKE_APPS === "1")("live Sarvam resumes an approved tool with the original action", async () => {
  const {configuredConnections} = await import("@bindu/providers");
  vi.stubEnv("BINDU_MODEL_PROVIDER", "sarvam");
  vi.stubEnv("BINDU_TOOL_PROVIDER", "composio");
  vi.stubEnv("COMPOSIO_API_KEY", "unused");
  const service = configuredConnections()!;
  const app = {slug:"notion", name:"Notion", description:"Notes", categories:["notes"]};
  const action = {app:app.slug,connectionId:"private",tool:"NOTION_CREATE_PAGE",version:"1",preview:'{"title":"Brief"}'};
  const apps = vi.spyOn(service.catalog!, "apps").mockResolvedValue([app]);
  const list = vi.spyOn(service,"list").mockResolvedValue([{id:"private",app:app.slug,status:"connected"}]);
  const search = vi.spyOn(service,"search").mockResolvedValue({tools:[{tool:action.tool,description:"Create page",parameters:undefined}],steps:[]});
  const tool = vi.spyOn(service.catalog!,"tool").mockResolvedValue({
    slug:action.tool,version:"1",name:"Create page",toolkit:{slug:"notion"},description:"Create a page by title",
    input_parameters:{type:"object",properties:{title:{type:"string"}},required:["title"]},tags:["createHint"],
  });
  const execute = vi.spyOn(service,"execute").mockImplementation(async (_owner,_tool,_args,_run,_task,decision) =>
    decision === "approve" ? {result:"Created page reference 54721"} : {action,app,title:"Create page"});
  try {
    const bot = await parsed<Bot>(await request("bots","POST",{name:"Write smoke"}));
    const {path,url,question} = await waitingQuestion(bot,
      'Use app_execute with NOTION_CREATE_PAGE and {"title":"Brief"} to create my Notion page. After approval report its reference number.');
    expect(question.action).toEqual(action);
    expect((await request(url,"POST",{choices:[],custom:"Approve"})).status).toBe(404);
    expect((await request(url,"POST",{choices:["Approve"]})).ok).toBe(true);
    const journal = await events(await request(path + "/events"));
    expect(journal.at(-1)).toMatchObject({type:"status",status:"completed"});
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[1].slice(0,5)).toEqual(execute.mock.calls[0].slice(0,5));
    expect(execute.mock.calls[1][5]).toBe("approve");
    expect(journal.filter(e => e.type === "text").map(e => e.text).join("")).toContain("54721");
  } finally {
    for (const mock of [apps,list,search,tool,execute]) mock.mockRestore();
    vi.unstubAllEnvs();
  }
},90000);

test("background connection check resumes only the owner’s pending turn once", async () => {
  const {configuredConnections} = await import("@bindu/providers");
  vi.stubEnv("BINDU_TOOL_PROVIDER", "fixture");
  try {
    const bot = await parsed<Bot>(await request("bots","POST",{name:"App return"}));
    const {path,url,question} = await waitingQuestion(bot, "/connect demo");
    const actor = client.owner.getOrCreate(["fixture-alice"]);
    const run = path.split("/").at(-1)!;
    expect((await request(url, "POST", {choices:["Connected"]})).status).toBe(404);
    expect((await request(url, "POST", {choices:[],custom:"Connected"})).status).toBe(404);
    await configuredConnections()!.connect("fixture-alice");
    await actor.checkApps(bot.id, run, question.id, Date.now());
    await actor.checkApps(bot.id, run, question.id, Date.now());
    const journal = await events(await request(path + "/events"));
    expect(journal.filter(e => e.type === "answer")).toHaveLength(1);
    expect(journal.at(-1)).toMatchObject({type:"status",status:"completed"});
  } finally {
    vi.unstubAllEnvs();
  }
},15000);

test("memory is shared by one user's bots, private from other users, and guarded against stale editor saves", async () => {
  const travel = await parsed<Bot>(await request("bots","POST",{name:"Travel",instructions:""}));
  const food = await parsed<Bot>(await request("bots","POST",{name:"Food",instructions:""}));
  const say = async (bot: Bot, prompt: string) => {
    const run = await parsed<Run>(await request(`bots/${bot.id}/runs`,"POST",{prompt}));
    await wait(300);
    return (await events(await request(`bots/${bot.id}/runs/${run.id}/events`))).filter(e=>e.type==="text").map(e=>e.text).join("");
  };
  expect(await parsed(await request("memory"))).toMatchObject({text:"", enabled:true});
  expect(await say(travel, "/remember Prefers trains over flights")).toBe("Saved: Prefers trains over flights");
  expect(await say(food, "/remember Vegetarian")).toBe("Saved: Vegetarian");
  const shared = await parsed<{text:string; version:number}>(await request("memory"));
  expect(shared.text).toBe("- Prefers trains over flights\n- Vegetarian");
  expect(await parsed(await request("memory","GET",undefined,"fixture-bob"))).toMatchObject({text:""});
  expect(await say(food, "/remember My api key is sk-live1234567890abcdef")).toBe("Saved: My api key is [redacted]");
  expect((await request("memory","PUT",{text:"- Edited", version:shared.version})).status).toBe(409);
  const latest = await parsed<{version:number}>(await request("memory"));
  expect(await parsed(await request("memory","PUT",{text:"- Edited", version:latest.version}))).toMatchObject({text:"- Edited"});
  expect(await say(travel, "/forget Edited")).toBe("Removed: Edited");
  expect(await parsed(await request("memory","PATCH",{enabled:false}))).toMatchObject({enabled:false});
  expect(await say(travel, "/remember Anything")).toBe("Memory is turned off in Settings.");
  expect((await request("memory","PUT",{text:"x"}).then(r=>r.status))).toBe(400);
  await request("memory","PATCH",{enabled:true});
});

test("a single paste imports bots, active schedules and memory without duplicating them on retry", async () => {
  const user = "fixture-bob";
  const call = (path: string, method = "GET", body?: unknown) => request(path, method, body, user);
  const json = (...bots: object[]) => "Here you go:\n```json\n" + JSON.stringify({format:"grok-bot-export", version:1, bots}) + "\n```";
  const text = json(
    {name:"Grok researcher", instructions:"Track prices.", user_facts:["Prefers metric units"],
      routines:[{name:"Digest", instruction:"Send the digest.", trigger:"schedule", schedule_cron:"0 9 * * 1", timezone:"Asia/Kolkata"}]},
    {name:"Grok writer", instructions:"Edit posts.", routines:[{name:"Mentions", instruction:"Reply.", trigger:"slack"}]},
  );
  expect((await call("import/grok","POST",{text:"just chatting"})).status).toBe(422);
  expect(await parsed(await call("import/grok","POST",{text}))).toMatchObject({
    bots:2, schedules:1, paused:0, memory:1, skipped:{schedules:1},
  });
  const bots = await parsed<Bot[]>(await call("bots"));
  const researcher = bots.find(bot => bot.name === "Grok researcher")!;
  expect(researcher.instructions).toBe("Track prices.");
  expect(await parsed<Schedule[]>(await call(`bots/${researcher.id}/schedules`))).toEqual([expect.objectContaining({prompt:"Send the digest.", cron:"0 9 * * 1", timezone:"Asia/Kolkata", enabled:true, nextRunAt:expect.any(String)})]);
  expect((await parsed<{text:string}>(await call("memory"))).text).toContain("- Prefers metric units (imported)");
  expect(researcher.avatar?.shape).not.toEqual(bots.find(bot => bot.name === "Grok writer")?.avatar?.shape);
  expect(await parsed(await call("import/grok","POST",{text}))).toMatchObject({bots:0,schedules:0,memory:0,skipped:{bots:2}});
  const partial = JSON.stringify({user_facts:["Takes the train"]});
  expect(await parsed(await call("import/grok","POST",{text:partial,includeMemory:false}))).toMatchObject({memory:0});
  expect(await parsed(await call("import/grok","POST",{text:partial}))).toMatchObject({memory:1,bots:0});
  expect((await parsed<Bot[]>(await request("bots"))).some(bot => bot.name === "Grok researcher")).toBe(false);
});

test("a scheduler outage and disabled memory still leave the other imports usable", async () => {
  using registration = vi.spyOn(scheduling, "createSchedule").mockRejectedValueOnce(new Error("offline"));
  const call = (path: string, method = "GET", body?: unknown) => request(path, method, body, "fixture-bob");
  await call("memory", "PATCH", {enabled:false});
  try {
    const text = JSON.stringify({user_facts:["Speaks Hindi"], bots:[
      {name:"Grok editor", schedules:[{cron:"0 9 * * *", prompt:"Draft"}]},
      {name:"Grok planner", schedules:[{cron:"0 10 * * *", prompt:"Plan", paused:true}]},
    ]});
    const result = await parsed(await call("import/assistant", "POST", {text, timezone:"UTC"}));
    expect(registration).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({bots:2, schedules:1, paused:1, memory:0, skipped:{schedules:1,memory:1}});
    const planner = (await parsed<Bot[]>(await call("bots"))).find(bot => bot.name === "Grok planner")!;
    expect(await parsed(await call(`bots/${planner.id}/schedules`))).toMatchObject([{enabled:false,prompt:"Plan"}]);
  } finally {
    await call("memory", "PATCH", {enabled:true});
  }
});
