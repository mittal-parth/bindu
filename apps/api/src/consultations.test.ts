import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { expect, test } from "vitest";
import { setTimeout as wait } from "node:timers/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { consultationExtension, type ConsultationHooks } from "./consultations.js";

test("one chat asks two specialists at once and receives attributed results", async () => {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const targets = [
    {id: "weather", name: "Weather Planner", instructions: "Forecast role"},
    {id: "transit", name: "Transit Planner", instructions: "Transit role"},
  ];
  const progress: Parameters<ConsultationHooks["progress"]>[0][] = [];
  let releaseWorkers!: () => void;
  const bothStarted = new Promise<void>(resolve => { releaseWorkers = resolve; });
  const started = new Set<string>();
  const work = async ({messages}: {messages: unknown[]}) => {
    const transcript = JSON.stringify(messages);
    const weather = transcript.includes("Forecast role");
    expect(transcript).toContain(weather ? "Check the forecast" : "Check train closures");
    expect(transcript).toContain(weather ? "Forecast role" : "Transit role");
    expect(transcript).not.toContain("Plan Saturday in Lisbon");
    expect(transcript).not.toContain("ask_bots");
    started.add(weather ? "weather" : "transit");
    if (started.size === 2) releaseWorkers();
    await bothStarted;
    return fauxAssistantMessage(weather ? "Rain in the morning." : "The green line is closed.");
  };
  faux.setResponses([
    ({messages}) => {
      const transcript = JSON.stringify(messages);
      expect(transcript).toContain("Weather Planner");
      expect(transcript).toContain("Transit Planner");
      expect(transcript).not.toContain("Forecast role");
      expect(transcript).not.toContain("Transit role");
      return fauxAssistantMessage(fauxToolCall("ask_bots", {assignments: [
        {bot_id: "weather", task: "Check the forecast"},
        {bot_id: "transit", task: "Check train closures"},
      ]}), {stopReason: "toolUse"});
    },
    work, work,
    ({messages}) => {
      const transcript = JSON.stringify(messages);
      expect(transcript).toContain("Weather Planner");
      expect(transcript).toContain("Rain in the morning.");
      expect(transcript).toContain("Transit Planner");
      expect(transcript).toContain("The green line is closed.");
      return fauxAssistantMessage("Use the bus and pack a raincoat.");
    },
  ]);
  const registry = createRegistry();
  registry.install(consultationExtension({
    targets: () => targets,
    enabled: () => true,
    deadline: Date.now() + 2_000,
    acquire: async () => () => {},
    progress: async event => { progress.push(event); return true; },
  }));
  const harness = await Harness.open(new MemoryStorage(), {models, registry}, context);
  try {
    const root = await harness.root(context, {agent: {model: {provider: faux.provider.id, modelId: faux.getModel().id}}});
    const submission = await root.submit({type: "input", content: "Plan Saturday in Lisbon"}, context);
    expect((await submission.wait(context)).status).toBe("done");
    expect(started).toEqual(new Set(["weather", "transit"]));
    expect(progress).toContainEqual(expect.objectContaining({botId: "weather", status: "completed"}));
    expect(progress).toContainEqual(expect.objectContaining({botId: "transit", status: "completed"}));
  } finally {
    releaseWorkers();
    await harness.close(context);
  }
});

test("a specialist deadline preserves another specialist's completed answer", async () => {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const targets = [
    {id: "fast", name: "Transit", instructions: "Transit specialist"},
    {id: "slow", name: "Weather", instructions: "Weather specialist"},
  ];
  const progress: Parameters<ConsultationHooks["progress"]>[0][] = [];
  let cancelled = false;
  const report = async ({messages}: {messages: unknown[]}, options?: {signal?: AbortSignal}) => {
    if (JSON.stringify(messages).includes("Transit specialist")) return fauxAssistantMessage("Take the metro.");
    await wait(2000, undefined, {signal: options?.signal}).catch(() => { cancelled = true; });
    return fauxAssistantMessage("Too late.");
  };
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("ask_bots", {assignments: [
      {bot_id: "fast", task: "Suggest a route"}, {bot_id: "slow", task: "Check conditions"},
    ]}), {stopReason: "toolUse"}),
    report, report,
    ({messages}) => {
      expect(JSON.stringify(messages)).toContain("Take the metro.");
      expect(JSON.stringify(messages)).toContain("ran out of time");
      return fauxAssistantMessage("Take the metro. Weather could not be verified.");
    },
  ]);
  const registry = createRegistry();
  registry.install(consultationExtension({
    targets: () => targets, enabled: () => true, deadline: Date.now() + 400,
    acquire: async () => () => {},
    progress: async event => { progress.push(event); return true; },
  }));
  const harness = await Harness.open(new MemoryStorage(), {models, registry}, context);
  try {
    const root = await harness.root(context, {agent: {model: {provider: faux.provider.id, modelId: faux.getModel().id}}});
    const submission = await root.submit({type: "input", content: "Plan the route"}, context);
    expect((await submission.wait(context)).status).toBe("done");
    expect(progress).toContainEqual(expect.objectContaining({botId: "fast", status: "completed"}));
    expect(progress).toContainEqual(expect.objectContaining({botId: "slow", status: "timed_out"}));
    expect(cancelled).toBe(true);
  } finally { await harness.close(context); }
});

test("reopening a turn recovers the same unfinished specialist and its sibling's answer", async () => {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const targets = [
    {id: "weather", name: "Weather", instructions: "Weather specialist"},
    {id: "transit", name: "Transit", instructions: "Transit specialist"},
  ];
  const progress: Parameters<ConsultationHooks["progress"]>[0][] = [];
  let weatherAttempts = 0;
  const report = async ({messages}: {messages: unknown[]}, options?: {signal?: AbortSignal}) => {
    if (JSON.stringify(messages).includes("Transit specialist")) return fauxAssistantMessage("Take the bus.");
    if (++weatherAttempts === 1) await wait(4000, undefined, {signal: options?.signal}).catch(() => {});
    return fauxAssistantMessage("Pack a raincoat.");
  };
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("ask_bots", {assignments: [
      {bot_id: "weather", task: "Check conditions"}, {bot_id: "transit", task: "Suggest a route"},
    ]}), {stopReason: "toolUse"}),
    report, report, report,
    ({messages}) => {
      expect(JSON.stringify(messages)).toContain("Take the bus.");
      expect(JSON.stringify(messages)).toContain("Pack a raincoat.");
      return fauxAssistantMessage("Take the bus and pack a raincoat.");
    },
  ]);
  const registry = createRegistry();
  registry.install(consultationExtension({
    targets: () => targets, enabled: () => true, deadline: Date.now() + 4000,
    acquire: async () => () => {},
    progress: async event => { progress.push(event); return true; },
  }));
  const directory = await mkdtemp(join(tmpdir(), "bindu-consultations-"));
  const open = async () => Harness.open(await openNodeSqliteStorage(join(directory, "chat.sqlite")), {models, registry}, context);
  const ask = async (harness: Harness) => {
    const root = await harness.root(context, {agent: {model: {provider: faux.provider.id, modelId: faux.getModel().id}}});
    return root.submit({type: "input", content: "Plan the trip", requestId: "trip"}, context);
  };
  try {
    const first = await open();
    try {
      await ask(first);
      await expect.poll(() => ({weatherAttempts, transitDone: progress.some(event => event.botId === "transit" && event.status === "completed")}))
        .toEqual({weatherAttempts: 1, transitDone: true});
    } finally { await first.close(context); }

    const resumed = await open();
    try {
      expect((await (await ask(resumed)).wait(context)).status).toBe("done");
      for (const {id} of targets) {
        const relevant = progress.filter(event => event.botId === id);
        expect(new Set(relevant.map(event => event.id)).size).toBe(1);
        expect(relevant.at(-1)?.status).toBe("completed");
      }
    } finally { await resumed.close(context); }
  } finally { await rm(directory, {recursive: true, force: true}); }
}, 7000);
