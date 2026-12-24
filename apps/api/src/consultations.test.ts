import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createRegistry, Harness, type LiveState } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { admitHandoffs, batchReady, consultationExtension, consultationReady, consultationSignalKey, handoffBatch, handoffResults, resumeConsulting } from "./consultations.js";
import { enqueue, newOwnerState, readHistory, resolveReply, setStatus } from "./state.js";

const assignments = [
  {bot_id: "weather", task: "Check conditions"},
  {bot_id: "transit", task: "Suggest a route"},
];

function trip() {
  const state = newOwnerState();
  state.bots = [
    {id: "trip", name: "Trip Planner"},
    {id: "weather", name: "Weather Planner"},
    {id: "transit", name: "Transit Planner"},
  ].map(bot => ({...bot, instructions: "", createdAt: "2026-06-25T00:00:00Z"}));
  state.botEngines = {trip: "sarvam", weather: "sarvam", transit: "sarvam"};
  const source = enqueue(state, "trip", "Plan the trip");
  setStatus(state, source, "running");
  return {state, source};
}

test("a handoff is queued in the receiving chat with a durable link and sender", () => {
  const {state, source} = trip();
  const previous = enqueue(state, "weather", "Earlier context");
  const batch = admitHandoffs(state, source, "ask", assignments);
  if ("error" in batch) throw new Error(batch.error);
  expect(batch.created).toBe(true);
  const human = enqueue(state, "weather", "New user message");
  const weather = batch.runs[0];
  expect(readHistory(state, "weather")?.runs.map(run => run.id)).toEqual([previous.id, weather.id, human.id]);
  expect(weather).toMatchObject({status: "queued", prompt: "Check conditions", handoff: {
    sourceRunId: source.id, sourceBotId: "trip", sourceBotName: "Trip Planner", taskId: "ask",
  }});
  expect(resolveReply(state, "weather", {runId: weather.id})).toMatchObject({sender: "Trip Planner", text: weather.prompt});
  expect(resolveReply(state, "transit", {runId: weather.id})).toBeUndefined();
  expect(admitHandoffs(state, source, "ask", assignments)).toEqual({created: false, runs: batch.runs});
});

test("the source resumes at the deadline with replies from bots that finished", () => {
  const {state, source} = trip();
  const batch = admitHandoffs(state, source, "ask", assignments);
  if ("error" in batch) throw new Error(batch.error);
  const [weather, transit] = batch.runs;
  setStatus(state, source, "consulting");
  setStatus(state, transit, "completed");
  state.handoffReplies = {[transit.id]: "Take the bus."};
  expect(resumeConsulting(state, source)).toEqual(weather.handoff);
  expect(source.status).toBe("consulting");
  resumeConsulting(state, source, "ask", weather.handoff?.deadline);
  expect(source.status).toBe("queued");
  expect(weather.status).toBe("interrupted");
  expect(handoffResults(state, batch.runs)).toEqual([
    expect.objectContaining({bot: "Weather Planner", status: "interrupted"}),
    {bot: "Transit Planner", status: "completed", answer: "Take the bus."},
  ]);
});

test("parallel chats cannot form a cycle while waiting for one another", () => {
  const {state, source} = trip();
  const weather = enqueue(state, "weather", "Plan a rain day");
  const transit = enqueue(state, "transit", "Plan a route");
  setStatus(state, weather, "running");
  setStatus(state, transit, "running");
  expect(admitHandoffs(state, source, "trip-ask", [assignments[0]])).toHaveProperty("runs");
  expect(admitHandoffs(state, weather, "weather-ask", [assignments[1]])).toHaveProperty("runs");
  expect(admitHandoffs(state, transit, "transit-ask", [{bot_id: "trip", task: "Suggest a destination"}])).toHaveProperty("error");
  expect(admitHandoffs(state, transit, "foreign-ask", [{bot_id: "foreign", task: "Suggest a destination"}])).toHaveProperty("error");
});

test("a Pi turn resumes a persisted batch after reopening without sending it twice", async () => {
  const {state, source} = trip();
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses([
    ({messages}) => {
      expect(JSON.stringify(messages)).toContain("Weather Planner");
      return fauxAssistantMessage(fauxToolCall("ask_bots", {assignments}), {stopReason: "toolUse"});
    },
    ({messages}) => {
      expect(JSON.stringify(messages)).toContain("Take the bus.");
      expect(JSON.stringify(messages)).toContain("Pack a raincoat.");
      return fauxAssistantMessage("Take the bus and pack a raincoat.");
    },
  ]);
  const registry = createRegistry();
  let admitted = 0;
  registry.install(consultationExtension({
    targets: () => state.bots.slice(1),
    enabled: () => true,
    ready: taskId => batchReady(handoffBatch(state, source.id, taskId)),
    async dispatch(taskId, requests) {
      const batch = admitHandoffs(state, source, taskId, requests);
      if ("error" in batch) return batch.error;
      if (batch.created) admitted++;
      return handoffResults(state, batch.runs);
    },
  }));
  const directory = await mkdtemp(join(tmpdir(), "bindu-consultations-"));
  const open = async () => Harness.open(await openNodeSqliteStorage(join(directory, "chat.sqlite")), {models, registry}, context);
  const rootFor = (harness: Harness) => harness.root(context, {agent: {model: {provider: faux.provider.id, modelId: faux.getModel().id}}});
  const input = {type: "input" as const, content: source.prompt, requestId: source.id};
  try {
    const first = await open();
    try {
      const root = await rootFor(first);
      const watch = await root.watch(context);
      watch.start(async () => {});
      try {
        await root.submit(input, context);
        await expect.poll(() => (watch.value.docs["pi.live"] as LiveState | undefined)?.tools?.[0]?.status).toBe("sleeping");
      } finally { await watch.stop(); }
    } finally { await first.close(context); }

    setStatus(state, source, "consulting");
    const [weather, transit] = handoffBatch(state, source.id);
    state.handoffReplies = {[weather.id]: "Pack a raincoat.", [transit.id]: "Take the bus."};
    setStatus(state, weather, "completed");
    setStatus(state, transit, "completed");
    resumeConsulting(state, source);
    setStatus(state, source, "running");
    const resumed = await open();
    try {
      const root = await rootFor(resumed);
      const watch = await root.watch(context);
      try {
        const submission = await root.submit(input, context);
        const slot = (watch.value.docs["pi.live"] as LiveState).tools?.[0];
        if (!slot?.taskId) throw new Error("Missing saved task");
        await resumed.signal(slot.taskId, consultationReady, consultationSignalKey, true, context);
        expect((await submission.wait(context)).status).toBe("done");
        expect(admitted).toBe(1);
      } finally { await watch.stop(); }
    } finally { await resumed.close(context); }
  } finally { await rm(directory, {recursive: true, force: true}); }
});
