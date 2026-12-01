import { describe, expect, test } from "vitest";
import { CronExpressionParser } from "cron-parser";
import { decideApproval, dispatchOccurrence, emit, enqueue, newOwnerState, readEvents, setStatus } from "./state.js";
import { scheduleInput } from "./schedules.js";
import { verifyOwner } from "./auth.js";

function seed() {
  const state = newOwnerState();
  state.bots.push({id:"bot-a", name:"A", instructions:"", createdAt:""}, {id:"bot-b", name:"B", instructions:"", createdAt:""});
  state.schedules.push({id:"schedule", botId:"bot-a", enabled:true, cron:"0 9 * * *", timezone:"Asia/Kolkata", prompt:"Hello"});
  return state;
}

describe("durable state", () => {
  test("occurrences deduplicate by schedule and native due time", () => {
    const state = seed();
    const first = dispatchOccurrence(state, "schedule", 123);
    expect(dispatchOccurrence(state, "schedule", 123)).toEqual(first);
    expect(state.runs).toHaveLength(1);
    expect(dispatchOccurrence(state, "schedule", 124)?.runId).not.toBe(first?.runId);
    state.schedules[0].enabled = false;
    expect(dispatchOccurrence(state, "schedule", 125)).toBeNull();
    expect(state.runs).toHaveLength(2);
  });
  test("event cursors are ordered and owner/bot scoped", () => {
    const state = seed();
    const run = enqueue(state, "bot-a", "hello");
    enqueue(state, "bot-b", "other");
    setStatus(state, run, "running");
    emit(state, run.id, {type:"text", text:"reply"});
    setStatus(state, run, "completed");
    const replay = readEvents(state, "bot-a", run.id, 1);
    expect(replay?.events.map(e=>e.id)).toEqual([3,4,5]);
    expect(readEvents(state, "bot-b", run.id, 0)).toBeNull();
    expect(readEvents(newOwnerState(), "bot-a", run.id, 0)).toBeNull();
  });
  test("denied or terminal approvals cannot be executed again", () => {
    const state = seed();
    const run = enqueue(state, "bot-a", "draft");
    state.approvals.push({id:"approval",runId:run.id,summary:"draft",status:"pending"});
    setStatus(state,run,"waiting");
    expect(decideApproval(state,"bot-b",run.id,"approval",true)).toBeNull();
    expect(decideApproval(state,"bot-a",run.id,"approval",false)?.status).toBe("denied");
    expect(decideApproval(state,"bot-a",run.id,"approval",true)).toBeNull();
    setStatus(state,run,"cancelled");
    expect(decideApproval(state,"bot-a",run.id,"approval",true)).toBeNull();
  });
  test("rejects invalid cron and timezone; daily wall clock crosses DST", () => {
    const input = {prompt:"Morning",cron:"0 9 * * *",timezone:"America/New_York"};
    expect(scheduleInput.safeParse(input).success).toBe(true);
    expect(scheduleInput.safeParse({...input,timezone:"Mars/Olympus"}).success).toBe(false);
    expect(scheduleInput.safeParse({...input,cron:"70 9 * * *"}).success).toBe(false);
    const cron = CronExpressionParser.parse(input.cron, {tz:input.timezone,currentDate:"2026-03-07T00:00:00Z"});
    expect(cron.next().toISOString()).toBe("2026-03-07T14:00:00.000Z");
    expect(cron.next().toISOString()).toBe("2026-03-08T13:00:00.000Z");
  });
  test("only explicit fixture mode accepts fixture identity", async () => {
    expect(await verifyOwner("Bearer fixture-alice", {BINDU_AUTH_MODE:"fixture"})).toBe("fixture-alice");
    expect(await verifyOwner("Bearer other", {BINDU_AUTH_MODE:"fixture"})).toBeNull();
    expect(await verifyOwner(null, {})).toBeNull();
    await expect(verifyOwner("Bearer fixture-alice", {})).rejects.toThrow("not configured");
  });
});
