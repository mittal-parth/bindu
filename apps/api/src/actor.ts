import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { actor, setup } from "rivetkit";
import { db } from "rivetkit/db";
import type { Bot, BrowserSession, Artifact } from "../../../packages/contracts/src/index.js";
import { defaultAvatar, type BotAvatar } from "@bindu/contracts/avatar";
import { decideApproval, dispatchOccurrence, emit, enqueue, newOwnerState, readEvents, setStatus, terminal } from "./state.js";

import { createSchedule, updateSchedule, deleteSchedule, listSchedules, reconcileSchedules, scheduleCommand, demoSchedule, scheduleInput } from "./schedules.js";
import type { z } from "zod";
import { runPiTurn } from "./pi.js";

const configuredEngine = () => process.env.BINDU_MODEL_PROVIDER === "sarvam" ? "sarvam" : "fixture";
type ScheduleInput = z.infer<typeof scheduleInput>;

export const owner = actor({
  state: newOwnerState(),
  db: db(),
  vars: { activeBots: {} as Record<string,true> },
  options: { actionTimeout: 180_000 },
  onWake: async (c) => {
    // Migrate fixture actors created prior to harness selection without changing
    // the model assigned to an existing conversation.
    c.state.botEngines ??= {};
    c.state.baseByRun ??= {};
    for (const bot of c.state.bots) {
      bot.avatar ??= { ...defaultAvatar };
      bot.avatar.material ??= "flat";
      c.state.botEngines[bot.id] ??= c.state.runs.some(run=>run.botId===bot.id) ? "fixture" : configuredEngine();
    }
    for (const run of c.state.runs) {
      if (run.status !== "running") continue;
      const replayable = c.state.botEngines[run.botId] === "sarvam" && configuredEngine() === "sarvam" && !run.prompt.startsWith("/schedule ");
      const status = replayable ? "queued" : "interrupted";
      setStatus(c.state, run, status);
      c.log.info({msg:"Run recovered after Actor wake",runId:run.id,status});
    }
    await reconcileSchedules(c);
    if (c.state.runs.some((run) => run.status === "queued")) {
      await c.schedule.after(100, "pump");
    }
  },
  actions: {
    bots: (c) => c.state.bots,
    createBot: (c, name: string, instructions: string, avatar?: BotAvatar) => {
      const bot: Bot = { id: randomUUID(), name, instructions, avatar: avatar ?? { ...defaultAvatar }, createdAt: new Date().toISOString() };
      c.state.bots.push(bot);
      c.state.botEngines[bot.id] = configuredEngine();
      return bot;
    },
    updateBot: (c, id: string, input: Partial<Pick<Bot, "name" | "instructions" | "avatar">>) => {
      const bot = c.state.bots.find((item) => item.id === id);
      if (!bot) return null;
      Object.assign(bot, input);
      return bot;
    },
    runs: (c, botId: string) => c.state.bots.some((bot) => bot.id === botId)
      ? c.state.runs.filter((run) => run.botId === botId) : null,
    createRun: async (c, botId: string, prompt: string) => {
      if (!c.state.bots.some((bot) => bot.id === botId)) return null;
      const run = enqueue(c.state, botId, prompt);
      c.log.info({msg:"Run admitted",runId:run.id,status:"queued"});
      await c.saveState({ immediate: true });
      await c.schedule.after(10, "pump");
      return run;
    },
    recordProviderEvent: async (c, event: { type: "browser"; session: BrowserSession } | { type: "artifact"; artifact: Artifact }) => {
      const id = event.type === "browser" ? event.session.runId : event.artifact.runId;
      if (!c.state.runs.some((run) => run.id === id)) return false;
      emit(c.state, id, event);
      await c.saveState({ immediate: true });
      return true;
    },
    events: (c, botId: string, runId: string, cursor: number) => readEvents(c.state, botId, runId, cursor),
    cancel: async (c, botId: string, runId: string) => {
      const run = c.state.runs.find((item) => item.botId === botId && item.id === runId);
      if (!run || terminal(run.status)) return null;
      setStatus(c.state, run, "cancelled");
      c.log.info({msg:"Run ended",runId:run.id,status:"cancelled"});
      await c.schedule.after(10, "pump");
      return run;
    },
    decide: async (c, botId: string, runId: string, id: string, approved: boolean) => {
      const approval = decideApproval(c.state, botId, runId, id, approved);
      if (!approval) return null;
      const run = c.state.runs.find((item) => item.id === runId)!;
      emit(c.state, run.id, { type: "text", text: approved ? "Approved action completed." : "Action denied; nothing was executed." });
      setStatus(c.state, run, "completed");
      await c.schedule.after(10, "pump");
      return approval;
    },
    schedules: (c, botId: string) => listSchedules(c, botId),
    createSchedule: (c, botId: string, input: ScheduleInput) => createSchedule(c, botId, input),
    updateSchedule: (c, botId: string, id: string, input: Partial<ScheduleInput>) => updateSchedule(c, botId, id, input),
    deleteSchedule: (c, botId: string, id: string) => deleteSchedule(c, botId, id),
    fire: async (c, id: string) => {
      // Use native scheduled occurrence rather than wall-clock time of delivery.
      if (!c.scheduledFire || c.scheduledFire.name !== id) return null;
      const receipt = dispatchOccurrence(c.state, id, c.scheduledFire.scheduledAt);
      if (receipt) {
        c.log.info({msg:"Schedule occurrence received",runId:receipt.runId,scheduleId:id});
        await c.saveState({ immediate: true });
        await c.schedule.after(10, "pump");
      }
      return receipt;
    },
    pump: async (c) => {
      const run = c.state.runs.find((candidate) => candidate.status === "queued" && !c.vars.activeBots[candidate.botId] &&
        !c.state.runs.some((other) => other.botId === candidate.botId && ["running", "waiting"].includes(other.status)));
      if (!run) return;
      c.vars.activeBots[run.botId]=true;
      setStatus(c.state, run, "running");
      try {
        await c.saveState({ immediate: true });
        const engine = c.state.botEngines[run.botId];
        if (engine !== configuredEngine()) {
          emit(c.state, run.id, {type:"error",message:"This bot belongs to a different configured harness; create a new bot or restore its harness."});
          setStatus(c.state, run, "failed");
          return;
        }
        const schedule = await scheduleCommand(c, run.botId, run.prompt) ?? (engine === "fixture" ? await demoSchedule(c, run.botId, run.prompt) : undefined);
        if (run.status !== "running") return;
        if (schedule !== undefined) {
          emit(c.state, run.id, {type:"text",text:schedule});
          setStatus(c.state, run, "completed");
        } else if (engine === "sarvam") {
          const bot = c.state.bots.find(item => item.id === run.botId)!;
          const outcome = await runPiTurn({
            db:c.db, bot:{...bot}, run:{...run},
            base:c.state.baseByRun[run.id],
            emitted:c.state.events.filter(event=>event.runId===run.id&&event.type==="text").map(event=>event.type==="text"?event.text:"").join(""),
            storeBase:async base=>{
              c.state.baseByRun[run.id]=base;
              await c.saveState({immediate:true});
            },
            append:async text=>{
              if(run.status!=="running")return;
              emit(c.state,run.id,{type:"text",text});
              await c.saveState({immediate:true});
            },
            cancelled:()=>run.status==="cancelled",
            schedule:async command=>{
              if(run.status!=="running")return "Run is no longer active";
              const result=await scheduleCommand(c,run.botId,command);
              await c.saveState({immediate:true});
              return result;
            },
          });
          if(run.status!=="running")return;
          if(outcome!=="completed")emit(c.state, run.id, {type:"error",message:outcome==="interrupted"?"Run interrupted during durable provider recovery":"Model turn did not complete"});
          setStatus(c.state,run,outcome);
        } else if (run.prompt.toLowerCase().startsWith("/approve ")) {
          const approval = { id: randomUUID(), runId: run.id, summary: run.prompt.slice(9), status: "pending" as const };
          c.state.approvals.push(approval);
          emit(c.state, run.id, { type: "approval", approval: { ...approval } });
          setStatus(c.state, run, "waiting");
        } else {
          // The fixture delay is configurable only for repeatable long-run acceptance.
          const fixtureDelay = Number(process.env.BINDU_FIXTURE_STEP_MS ?? 100);
          const stepMs = Number.isSafeInteger(fixtureDelay) && fixtureDelay >= 0 && fixtureDelay <= 65_000 ? fixtureDelay : 100;
          for (const chunk of ["I received your message: ", run.prompt]) {
            await wait(stepMs);
            if (run.status !== "running") return;
            emit(c.state, run.id, { type: "text", text: chunk });
            await c.saveState({ immediate: true });
          }
          setStatus(c.state, run, "completed");
        }
      } catch {
        if (run.status !== "running") return;
        emit(c.state, run.id, { type: "error", message: "Turn could not complete" });
        setStatus(c.state, run, "failed");
      } finally {
        delete c.vars.activeBots[run.botId];
        if (terminal(run.status)) c.log.info({msg:"Run ended",runId:run.id,status:run.status});
        await c.saveState({ immediate: true });
        if (c.state.runs.some((item) => item.status === "queued")) await c.schedule.after(10, "pump");
      }
    },
  },
});

/** Only the Bindu API can address owner actors; never expose the registry publicly. */
export const registry = setup({ use: { owner } });
