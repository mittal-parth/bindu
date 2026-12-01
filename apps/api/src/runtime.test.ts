import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createClient } from "rivetkit/client";
import { registry } from "./actor.js";
import { createHandler } from "./http.js";
import type { Bot, Run, RunEvent, Schedule } from "@bindu/contracts";

let client: ReturnType<typeof createClient<typeof registry>>;
let handler: ReturnType<typeof createHandler>;
let storage: string;

beforeAll(async () => {
  storage = await mkdtemp(join(tmpdir(),"bindu-actor-test-"));
  process.env.RIVETKIT_STORAGE_PATH = storage;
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
  method, headers:{Authorization:"Bearer "+user,"Content-Type":"application/json",...(cursor === undefined ? {} : {"Last-Event-ID":String(cursor)})},
  ...(body===undefined?{}:{body:JSON.stringify(body)}),
}));
const parsed = async <T>(response: Response): Promise<T> => {
  expect(response.ok).toBeTruthy();
  return await response.json() as T;
};
const events = async (response: Response) => {
  expect(response.ok).toBeTruthy();
  return (await response.text()).split("\n").filter(line=>line.startsWith("data: ")).map(line=>JSON.parse(line.slice(6)) as RunEvent);
};

test("native actor persists streamed events after HTTP acknowledgment and isolates users", async () => {
  const bot = await parsed<Bot>(await request("bots","POST",{name:"Integration",instructions:""}));
  const path = `bots/${bot.id}/runs`;
  const run = await parsed<Run>(await request(path,"POST",{prompt:"hello"}));
  await wait(500); // no HTTP stream or connected client while the work runs
  const all = await events(await request(`${path}/${run.id}/events`));
  expect(all.map(e=>e.type)).toEqual(["status","status","text","text","status"]);
  expect(all.filter(e=>e.type==="text").map(e=>e.text).join("")).toBe("Fixture reply: hello");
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

test("schedule command and UI toggle use the same native cron registry", async () => {
  const bot = await parsed<Bot>(await request("bots","POST",{name:"Schedules"}));
  const path = `bots/${bot.id}`;
  const run = await parsed<Run>(await request(path+"/runs","POST",{prompt:'/schedule create {"cron":"0 9 * * *","timezone":"Asia/Kolkata","prompt":"Morning"}'}));
  await events(await request(path+`/runs/${run.id}/events`));
  const list = await parsed<Schedule[]>(await request(path+"/schedules"));
  expect(list).toHaveLength(1);
  expect(list[0]).toMatchObject({enabled:true,timezone:"Asia/Kolkata"});
  const schedulePath = path+`/schedules/${list[0].id}`;
  expect(await parsed(await request(schedulePath,"PATCH",{enabled:false}))).toMatchObject({enabled:false});
  expect(await parsed(await request(schedulePath,"PATCH",{enabled:true}))).toMatchObject({enabled:true});
  expect((await request(schedulePath,"PATCH",{timezone:"Not/AZone"})).status).toBe(400);
  expect((await request(schedulePath,"PATCH",{enabled:false},"fixture-bob")).status).toBe(404);
  expect((await request(schedulePath,"DELETE")).status).toBe(204);
});
