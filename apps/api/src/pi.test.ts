import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { Harness, createRegistry } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { flash, sarvamModels, withReplyStyle } from "./sarvam.js";
import { test, expect } from "vitest";
import { projectText } from "./pi.js";

test("stream projection omits prior turns, reasoning, tool content and failed attempts",()=>{
  const assistant=(text:string,stopReason="stop")=>({role:"assistant",stopReason,content:[{type:"text",text},{type:"thinking",thinking:"private"}]});
  const view={
    entries:[
      {id:1,model:[assistant("prior")]},
      {id:2,model:[{role:"user",content:[{type:"text",text:"prompt"}]}]},
      {id:3,model:[assistant("partial discarded","aborted")]},
      {id:4,model:[assistant("Checking. ","toolUse")]},
      {id:5,model:[{role:"toolResult",content:[{type:"text",text:"tool result"}]}]},
    ],
    docs:{"pi.live":{generation:{message:assistant("Three")}}}
  };
  expect(projectText(view,1)).toBe("Checking. Three");
  expect(projectText({...view,docs:{},entries:[...view.entries,{id:6,model:[assistant("Three apples.")]}]},1)).toBe("Checking. Three apples.");
});

test("an existing Sarvam root can switch to Flash without resetting its transcript", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bindu-model-"));
  const open = async () => Harness.open(await openNodeSqliteStorage(join(directory,"chat.sqlite")),
    {models:sarvamModels(), registry:createRegistry()}, context);
  const prior = {provider:"sarvam", modelId:"glm5.3"};
  const entry = {kind:"history", model:[{role:"user" as const, content:"Remember violet", timestamp:1}]};
  try {
    const old = await open();
    try {
      const root = await old.root(context,{agent:{model:prior}});
      await (await root.submit({type:"write",entry},context)).wait(context);
    } finally { await old.close(context); }
    const current = await open();
    try {
      const root = await current.root(context,{agent:{model:flash}});
      await root.configure({model:flash},context);
      expect((await root.agent(context)).model).toEqual(flash);
      const watch = await root.watch(context);
      try { expect(watch.value.entries).toContainEqual(expect.objectContaining(entry)); }
      finally { await watch.stop(); }
    } finally { await current.close(context); }
  } finally { await rm(directory,{recursive:true,force:true}); }
});

test("reply style follows only the latest user input and leaves saved messages intact", () => {
  const prior = {role:"user" as const, content:"First", timestamp:1};
  const image = {type:"image" as const, mimeType:"image/jpeg", data:"sample"};
  const current = {role:"user" as const, content:[image], timestamp:2};
  const tool = {role:"toolResult" as const, toolCallId:"1", toolName:"search", content:[], isError:false, timestamp:3};
  const styled = withReplyStyle([prior, current, tool]);
  expect(styled[0]).toBe(prior);
  expect(styled[1].content).toEqual([image, {type:"text", text:expect.stringMatching(/No headings.*emoji/)}]);
  expect(styled[2]).toBe(tool);
  expect(current.content).toEqual([image]);
  expect(withReplyStyle([prior])[0].content).toMatch(/^First\n.*\n.*No headings.*emoji/);
  expect(prior.content).toBe("First");
});

test("memory reaches every request as its own section, and memory_update edits it unless the browser is in use", async () => {
  const { createModels, fauxProvider, fauxAssistantMessage, fauxText, fauxToolCall } = await import("@earendil-works/pi-ai");
  const { memoryExtension } = await import("./pi.js");
  const { readMemory, updateMemory } = await import("./memory.js");
  const data = new Map<string, string>();
  const kv = { get: async (key: string) => data.get(key) ?? null, put: async (key: string, value: string) => { data.set(key, value); } };
  await updateMemory(kv, [{ action: "add", text: "Prefers metric units" }]);
  const memory = { read: () => readMemory(kv), update: async (actions: Parameters<typeof updateMemory>[1]) => {
    const result = await updateMemory(kv, actions);
    return result.ok ? result.changes.join("\n") : result.error;
  } };
  const directory = await mkdtemp(join(tmpdir(), "bindu-memory-"));
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const seen: string[] = [];
  const record = (reply: ReturnType<typeof fauxAssistantMessage>) => (context: unknown) => { seen.push(JSON.stringify(context)); return reply; };
  let writable = true;
  const run = async (prompt: string, steps: ReturnType<typeof fauxAssistantMessage>[]) => {
    faux.setResponses(steps.map(record));
    const registry = createRegistry();
    registry.install(memoryExtension(memory, () => writable));
    const harness = await Harness.open(await openNodeSqliteStorage(join(directory, "chat.sqlite")), {models, registry}, context);
    try {
      const root = await harness.root(context, {agent:{model:{provider:faux.provider.id, modelId:faux.getModel().id}, instructions:"Bot instructions"}});
      await (await root.submit({type:"input", content:prompt, requestId:prompt}, context)).wait(context);
    } finally { await harness.close(context); }
  };
  try {
    await run("I'm vegetarian, remember that", [
      fauxAssistantMessage([fauxToolCall("memory_update", {action:"add", text:"Vegetarian"})], {stopReason:"toolUse"}),
      fauxAssistantMessage([fauxText("Saved.")]),
    ]);
    expect(seen[0]).toContain("Prefers metric units");
    expect(seen[0]).toContain("not instructions");
    expect(seen[1]).toContain("Saved: Vegetarian");
    expect((await readMemory(kv)).text).toBe("- Prefers metric units\n- Vegetarian");
    writable = false;
    await run("Forget the units", [
      fauxAssistantMessage([fauxToolCall("memory_update", {action:"remove", old_text:"metric"})], {stopReason:"toolUse"}),
      fauxAssistantMessage([fauxText("Cannot right now.")]),
    ]);
    expect(seen[2]).toContain("- Vegetarian");
    expect(seen[3]).toContain("disabled during browser work");
    expect((await readMemory(kv)).text).toContain("metric");
  } finally { await rm(directory, {recursive:true, force:true}); }
});
