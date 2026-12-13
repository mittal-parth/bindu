import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { actor, setup } from "rivetkit";
import { db } from "rivetkit/db";
import type { Approval, QuestionAnswer, Bot, BrowserSession, Artifact } from "../../../packages/contracts/src/index.js";
import { defaultAvatar, type BotAvatar } from "@bindu/contracts/avatar";
import { answerQuestion, botScreen, decideApproval, dispatchOccurrence, emit, enqueue, newOwnerState, readEvents, setStatus, terminal } from "./state.js";

import { createSchedule, updateSchedule, deleteSchedule, listSchedules, reconcileSchedules, scheduleCommand, demoSchedule, scheduleInput } from "./schedules.js";
import type { z } from "zod";
import { runPiTurn } from "./pi.js";
import { configuredGmailConnections, ProviderError } from "@bindu/providers";

const configuredEngine = () => process.env.BINDU_MODEL_PROVIDER === "sarvam" ? "sarvam" : "fixture";
type ScheduleInput = z.infer<typeof scheduleInput>;

const gmailError = (error: unknown) => error instanceof ProviderError ? error.message : "Gmail is unavailable.";
const draftPending = "The draft is waiting for the user's approval in Bindu.";

export const owner = actor({
  state: newOwnerState(),
  db: db(),
  vars: { activeBots: {} as Record<string,true>, decidingRuns: {} as Record<string,true> },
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
    screen: (c, botId: string) => botScreen(c.state, botId),
    runs: (c, botId: string) => c.state.bots.some((bot) => bot.id === botId)
      ? c.state.runs.filter((run) => run.botId === botId) : null,
    createRun: async (c, botId: string, prompt: string, imageIds?: string[]) => {
      if (!c.state.bots.some((bot) => bot.id === botId)) return null;
      const run = enqueue(c.state, botId, prompt, imageIds);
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
      if (!run || terminal(run.status) || c.vars.decidingRuns[runId]) return null;
      setStatus(c.state, run, "cancelled");
      c.log.info({msg:"Run ended",runId:run.id,status:"cancelled"});
      await c.schedule.after(10, "pump");
      return run;
    },
    answer: async (c, botId: string, runId: string, id: string, answer: QuestionAnswer) => {
      const run = answerQuestion(c.state, botId, runId, id, answer);
      if (!run) return null;
      await c.saveState({ immediate: true });
      await c.schedule.after(10, "pump");
      return run;
    },
    decide: async (c, botId: string, runId: string, id: string, approved: boolean) => {
      const run = c.state.runs.find(item => item.id === runId && item.botId === botId);
      if (!run || run.status !== "waiting" || c.vars.decidingRuns[runId]) return null;
      if (c.state.gmailApprovalIds?.[id]) {
        const pending = c.state.approvals.find(item => item.id === id && item.runId === runId && item.status === "pending");
        const gmail = configuredGmailConnections();
        if (!pending || !gmail) return null;
        c.vars.decidingRuns[runId] = true;
        try {
          const result = await gmail.respondApproval(c.key[0], id, approved ? "approve" : "deny", runId);
          pending.status = result.status;
          emit(c.state, run.id, { type: "approval", approval: { ...pending } });
          switch (result.status) {
            case "approved":
              emit(c.state, run.id, {type:"text", text:"\nDraft created in Gmail."});
              setStatus(c.state, run, "completed");
              break;
            case "denied":
              emit(c.state, run.id, {type:"text", text:"\nDraft denied."});
              setStatus(c.state, run, "completed");
              break;
            case "stale":
              emit(c.state, run.id, {type:"error", message:"Gmail was disconnected. Reconnect Gmail and request a new draft."});
              setStatus(c.state, run, "interrupted");
              break;
            case "uncertain":
              emit(c.state, run.id, {type:"error", message:"Gmail did not confirm the result. Check Gmail Drafts before requesting another."});
              setStatus(c.state, run, "interrupted");
              break;
          }
          await c.saveState({immediate:true});
          await c.schedule.after(10, "pump");
          return pending;
        } finally {
          delete c.vars.decidingRuns[runId];
        }
      }
      const approval = decideApproval(c.state, botId, runId, id, approved);
      if (!approval) return null;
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
        const answers = new Map<string, QuestionAnswer>();
        for (const event of c.state.events) {
          if (event.runId === run.id && event.type === "answer") answers.set(event.questionId, event.answer);
        }
        const schedule = answers.size || run.imageIds?.length ? undefined : await scheduleCommand(c, run.botId, run.prompt) ?? (engine === "fixture" ? await demoSchedule(c, run.botId, run.prompt) : undefined);
        if (run.status !== "running") return;
        if (schedule !== undefined) {
          emit(c.state, run.id, {type:"text",text:schedule});
          setStatus(c.state, run, "completed");
        } else if (engine === "sarvam") {
          const bot = c.state.bots.find(item => item.id === run.botId)!;
          const gmail = configuredGmailConnections();
          const ownerId = c.key[0];
          const findDraft = () => c.state.approvals.find(item => item.runId === run.id && c.state.gmailApprovalIds?.[item.id]);
          const outcome = await runPiTurn({
            answers, ownerId, db:c.db, bot:{...bot}, run:{...run},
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
            mail: gmail && {
              read: async () => {
                if (run.status !== "running") return "Run is no longer active.";
                try {
                  const connection = (await gmail.list(ownerId))[0];
                  if (!connection || connection.status !== "connected") return "Connect Gmail in the Connections panel first.";
                  const { messages } = await gmail.read(ownerId, connection.id);
                  return JSON.stringify({ untrustedInboxPreview: messages });
                } catch (error) { return gmailError(error); }
              },
              requestDraft: async (subject, body) => {
                if (run.status !== "running") return "Run is no longer active.";
                if (findDraft()) return draftPending;
                try {
                  const connection = (await gmail.list(ownerId))[0];
                  if (!connection || connection.status !== "connected") return "Connect Gmail in the Connections panel first.";
                  const proposed = await gmail.requestDraft(ownerId, connection.id, { operationId: run.id, subject, body }, run.id);
                  if (run.status !== "running") return "Run is no longer active.";
                  if (proposed.status !== "pending") return "This draft approval can no longer be requested.";
                  const approval: Approval = { id: proposed.id, runId: run.id, summary: proposed.summary, preview: body, status: "pending" };
                  if (!findDraft()) {
                    (c.state.gmailApprovalIds ??= {})[approval.id] = true;
                    c.state.approvals.push(approval);
                    await c.saveState({immediate:true});
                  }
                  return draftPending;
                } catch (error) { return gmailError(error); }
              },
            },
          });
          if(run.status!=="running")return;
          if (typeof outcome === "object") {
            emit(c.state, run.id, { type: "question", question: outcome });
            setStatus(c.state, run, "waiting");
            return;
          }
          const draft = findDraft();
          if (draft?.status === "pending") {
            emit(c.state, run.id, { type: "approval", approval: { ...draft } });
            setStatus(c.state, run, "waiting");
            return;
          }
          if(outcome!=="completed")emit(c.state, run.id, {type:"error",message:outcome==="interrupted"?"Run interrupted during durable provider recovery":"Model turn did not complete"});
          setStatus(c.state,run,outcome);
        } else if (run.prompt.startsWith("/ask ")) {
          const answer = answers.get("fixture");
          if (answer) {
            emit(c.state, run.id, { type: "text", text: "You chose " + [...answer.choices, answer.custom].filter(Boolean).join(", ") });
            setStatus(c.state, run, "completed");
          } else {
            const multiple = run.prompt.startsWith("/ask many ");
            emit(c.state, run.id, { type: "question", question: {
              id: "fixture", question: run.prompt.slice(multiple ? 10 : 5), multiple,
              options: multiple ? ["Email", "Calendar", "Tasks"] : ["Yes", "No"],
            } });
            setStatus(c.state, run, "waiting");
          }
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
