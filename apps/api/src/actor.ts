import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { actor, setup } from "rivetkit";
import type { Bot, BrowserSession, Artifact } from "../../../packages/contracts/src/index.js";
import { decideApproval, dispatchOccurrence, emit, enqueue, newOwnerState, readEvents, setStatus, terminal } from "./state.js";

import { createSchedule, updateSchedule, deleteSchedule, listSchedules, scheduleCommand, scheduleInput } from "./schedules.js";
import type { z } from "zod";
type ScheduleInput = z.infer<typeof scheduleInput>;

export const owner = actor({
  state: newOwnerState(),
  onWake: async (c) => {
    // A lost runner is an explicit interrupted turn until a harness proves replay.
    for (const run of c.state.runs) {
      if (run.status === "running") setStatus(c.state, run, "interrupted");
    }
    if (c.state.runs.some((run) => run.status === "queued")) {
      await c.schedule.after(100, "pump");
    }
  },
  actions: {
    bots: (c) => c.state.bots,
    createBot: (c, name: string, instructions: string) => {
      const bot: Bot = { id: randomUUID(), name, instructions, createdAt: new Date().toISOString() };
      c.state.bots.push(bot);
      return bot;
    },
    updateBot: (c, id: string, input: Partial<Pick<Bot, "name" | "instructions">>) => {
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
      await c.schedule.after(10, "pump");
      return run;
    },
    decide: async (c, botId: string, runId: string, id: string, approved: boolean) => {
      const approval = decideApproval(c.state, botId, runId, id, approved);
      if (!approval) return null;
      const run = c.state.runs.find((item) => item.id === runId)!;
      emit(c.state, run.id, { type: "text", text: approved ? "Approved fixture action completed." : "Action denied; nothing was executed." });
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
        await c.saveState({ immediate: true });
        await c.schedule.after(10, "pump");
      }
      return receipt;
    },
    pump: async (c) => {
      const run = c.state.runs.find((candidate) => candidate.status === "queued" &&
        !c.state.runs.some((other) => other.botId === candidate.botId && ["running", "waiting"].includes(other.status)));
      if (!run) return;
      setStatus(c.state, run, "running");
      await c.saveState({ immediate: true });
      try {
        // Explicitly limited deterministic fixture; real harness selection awaits gate.
        if (process.env.BINDU_MODEL_PROVIDER && process.env.BINDU_MODEL_PROVIDER !== "fixture") {
          throw new Error("Live harness not selected");
        }
        if (run.prompt.toLowerCase().startsWith("/approve ")) {
          const approval = { id: randomUUID(), runId: run.id, summary: run.prompt.slice(9), status: "pending" as const };
          c.state.approvals.push(approval);
          emit(c.state, run.id, { type: "approval", approval: { ...approval } });
          setStatus(c.state, run, "waiting");
        } else {
          const scheduled = await scheduleCommand(c, run.botId, run.prompt);
          for (const chunk of scheduled !== undefined ? [scheduled] : ["Fixture reply: ", run.prompt]) {
            await wait(100);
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
        await c.saveState({ immediate: true });
        if (c.state.runs.some((item) => item.status === "queued")) await c.schedule.after(10, "pump");
      }
    },
  },
});

/** Only the Bindu API can address owner actors; never expose the registry publicly. */
export const registry = setup({ use: { owner } });
