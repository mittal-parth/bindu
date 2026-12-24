import { track } from "./analytics.js";
import { browserChanged, browserHooks, decideBrowser, finishBrowser, parkBrowser } from "./browser.js";
import { armPush, deliverPush, deviceFor, newPushState, removeDevice, subscribe, type subscriptionInput } from "./push.js";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { actor, setup } from "rivetkit";
import { db, type RawAccess } from "rivetkit/db";
import { connectionQuestion } from "./app-tools.js";
import type { ManagedApp, QuestionAnswer, Bot, BotListItem, BrowserSession, Artifact, ChatCursor, ReplyTarget } from "../../../packages/contracts/src/index.js";
import { suggestedAvatar, defaultAvatar, type BotAvatar } from "@bindu/contracts/avatar";
import type { AssistantImportInput, AssistantImportResult } from "@bindu/contracts/grok";
import { AssistantImportError, importLimits, planAssistantImport } from "./grok-import.js";
import { answerQuestion, pendingQuestion, botScreen, decideApproval, dispatchOccurrence, emit, enqueue, botPreviews, newOwnerState, readHistory, readEvents, resolveReply, setStatus, terminal } from "./state.js";

import { createSchedule, updateSchedule, deleteSchedule, listSchedules, reconcileSchedules, scheduleCommand, demoSchedule, scheduleInput } from "./schedules.js";
import type { z } from "zod";
import { hasAllowance, usageMeter, usageSnapshot, limitMessage, settleUsage, weeklyLimit, type UsageBuffer } from "./usage.js";
import { runPiTurn, recoverUsage } from "./pi.js";
import { admitHandoffs, batchReady, consultationConcurrency, handoffBatch, handoffResults, resumeConsulting } from "./consultations.js";
import { readMemory, replaceMemory, setMemoryEnabled, updateMemory, type MemoryAction } from "./memory.js";
import { captureMemory, captureStart, captureTiming, uncaptured } from "./memory-capture.js";
import { completeFlash, type receiptFor } from "./sarvam.js";
import { configuredBrowser, configuredConnections } from "@bindu/providers";

type Receipt = ReturnType<typeof receiptFor>;
const configuredEngine = () => process.env.BINDU_MODEL_PROVIDER === "sarvam" ? "sarvam" : "fixture";
const runActionTimeoutMs = 180_000;
const consultationInFlightTokens = 8192;
type ScheduleInput = z.infer<typeof scheduleInput>;

/** Never accept a browser's connection status as proof of consent. */
async function appsConnected(owner: string, apps: ManagedApp[]) {
  const rows = await configuredConnections()?.list(owner, apps.map(app => app.slug));
  return apps.every(app => rows?.some(row => row.app === app.slug && row.status === "connected"));
}

/** Bind the same accounting operations to the original turn and Rivet retry action. */
function finishUsage(c: {
  state: ReturnType<typeof newOwnerState>;
  vars: { usageBuffer: UsageBuffer };
  db: RawAccess;
  saveState(options: {immediate:true}): Promise<void>;
  schedule: { after(delay:number, action:"retryUsage", id:string, attempt:number): Promise<unknown> };
  log: { error(event:{msg:string; runId:string; attempt:number}): void };
}, runId: string, attempt: number, reconcile: boolean) {
  return settleUsage({
    state:c.state, buffer:c.vars.usageBuffer,
    recover:(botId, base) => {
      // A delayed repair must stop at the next turn, even if this bot has kept chatting.
      const next = c.state.runs.find(run => run.botId === botId && c.state.baseByRun[run.id] > base);
      return recoverUsage(c.db, botId, base, next && c.state.baseByRun[next.id]);
    },
    save:() => c.saveState({immediate:true}),
    schedule:(delay, next) => c.schedule.after(delay, "retryUsage", runId, next),
    report:(msg, count) => c.log.error({msg, runId, attempt:count}),
  }, runId, attempt, reconcile);
}

/** Bot-facing memory edits return plain text for the model or fixture chat. */
function memoryHooks(kv: Parameters<typeof readMemory>[0]) {
  return {
    read: () => readMemory(kv),
    update: async (actions: MemoryAction[]) => {
      const result = await updateMemory(kv, actions);
      return result.ok ? result.changes.join("\n") || "Already saved." : result.error;
    },
  };
}

export const owner = actor({
  state: newOwnerState(),
  db: db(),
  vars: {
    previews: { cursor: 0, messages: {} as Record<string, string> },
    sendingPush: false, nextPushAt: 0, viewed: {} as Record<string,number>,
    usageBuffer: {} as UsageBuffer, activeBots: {} as Record<string,true>, decidingRuns: {} as Record<string,true>, activeConsultations: 0,
  },
  options: { actionTimeout: runActionTimeoutMs },
  onWake: async (c) => {
    // Migrate fixture actors created prior to harness selection without changing
    // the model assigned to an existing conversation.
    c.state.push ??= newPushState();
    c.state.usage ??= [];
    // Preserve separate charges in development actors created before receipt IDs.
    for (const receipt of c.state.usage) receipt.id ??= randomUUID();
    c.state.usagePending ??= {};
    c.state.botEngines ??= {};
    c.state.baseByRun ??= {};
    c.state.memoryCaptured ??= captureStart(c.state);
    for (const bot of c.state.bots) {
      bot.avatar ??= { ...defaultAvatar };
      bot.avatar.material ??= "flat";
      c.state.botEngines[bot.id] ??= c.state.runs.some(run=>run.botId===bot.id) ? "fixture" : configuredEngine();
    }
    for (const run of c.state.runs) {
      if (run.status !== "running") continue;
      if (c.state.browsing?.[run.id]?.executing) {
        emit(c.state,run.id,{type:"error", message:"Browser action interrupted. Check the website before trying again."});
        await finishBrowser(c.state,run,c.key[0],configuredBrowser());
        setStatus(c.state,run,"interrupted");
        continue;
      }
      const replayable = c.state.botEngines[run.botId] === "sarvam" && configuredEngine() === "sarvam" && !run.prompt.startsWith("/schedule ");
      const status = replayable ? "queued" : "interrupted";
      setStatus(c.state, run, status);
      c.log.info({msg:"Run recovered after Actor wake",runId:run.id,status});
    }
    for (const run of c.state.runs) {
      const pending = resumeConsulting(c.state, run);
      if (pending) await c.schedule.after(Math.max(1, pending.deadline - Date.now()), "expireHandoffs", run.id, pending.taskId);
    }
    for (const [id, pending] of Object.entries(c.state.usagePending)) {
      if (c.state.runs.some(run => run.id === id && run.status === "queued")) continue;
      const delay = Math.max(100, (pending.retryAt ?? 0) - Date.now());
      await c.schedule.after(delay, "retryUsage", id, pending.attempt).catch(() => {
        c.log.error({msg:"UsageAccountingFailed", runId:id});
      });
    }
    await armPush(c);
    await reconcileSchedules(c);
    if (c.state.runs.some((run) => run.status === "queued")) {
      await c.schedule.after(100, "pump");
    }
  },
  actions: {
    hasPush: (c, endpoint: string) => !!deviceFor(c.state.push, endpoint),
    subscribePush: async (c, subscription: z.infer<typeof subscriptionInput>) => {
      if (!subscribe(c.state.push, subscription)) return false;
      await c.saveState({ immediate: true });
      return true;
    },
    unsubscribePush: async (c, endpoint: string) => {
      const device = deviceFor(c.state.push, endpoint);
      if (device) {
        removeDevice(c.state.push, device);
        await c.saveState({ immediate: true });
      }
    },
    // A newer run or a wake may already have replaced this alarm.
    deliverPush: async (c, due: number) => {
      if (due === c.vars.nextPushAt) await deliverPush(c);
    },
    usage: (c) => usageSnapshot(c.state, Date.now(), undefined, c.vars.usageBuffer),
    canDictate: (c, botId: string) => c.state.bots.some(bot => bot.id === botId)
      ? hasAllowance(c.state, c.vars.usageBuffer) : null,
    recordDictation: async (c, botId: string, id: string, seconds: number) => {
      // Convert ₹0.50/min to GLM 5.3 Flash input equivalents at ₹13.50 per million.
      const input = Math.ceil(seconds * 0.50 * 1_000_000 / (60 * 13.50));
      const receipt = {id, at:Date.now(), botId, input, output:0};
      if (c.state.usage.some(entry => entry.id === id)) return;
      c.state.usagePending[id] = {attempt:0, dictation:receipt};
      await finishUsage(c, id, 0, false);
    },
    retryUsage: (c, id: string, attempt: number) => finishUsage(c, id, attempt, true),
    memory: (c) => readMemory(c.kv),
    /** Background pass for one bot. A later turn's alarm supersedes this one unless the sitting is long. */
    captureMemory: async (c, botId: string, runId: string) => {
      if (c.vars.activeBots[botId] || configuredEngine() !== "sarvam" || c.state.botEngines[botId] !== "sarvam") return;
      if (c.state.runs.some(run => run.botId === botId && !terminal(run.status))) return;
      const {runs, turns} = uncaptured(c.state, botId);
      if (!turns.length || (runs.at(-1)!.id !== runId && turns.length < captureTiming.maxTurns)) return;
      if (!hasAllowance(c.state, c.vars.usageBuffer)) return;
      const id = randomUUID();
      const charge = async (receipt?: Receipt) => {
        if (!receipt) return;
        // A standalone call settles like dictation: one receipt, retried until the ledger saves.
        c.state.usagePending[id] = {attempt:0, dictation:{...receipt, id, botId}};
        await finishUsage(c, id, 0, false);
      };
      try {
        const changes = await captureMemory(c.kv, turns, async (system, input) => {
          const {text, receipt} = await completeFlash(system, input);
          await charge(receipt);
          return text;
        });
        (c.state.memoryCaptured ??= {})[botId] = runs.at(-1)!.id;
        await c.saveState({immediate:true});
        if (changes.length) c.log.info({msg:"Memory captured", botId, count:changes.length});
      } catch (error) {
        await charge((error as {receipt?: Receipt}).receipt);
        c.log.warn({msg:"MemoryCaptureFailed", botId});
      }
    },
    saveMemory: (c, text: string, version: number) => replaceMemory(c.kv, text, version),
    setMemoryEnabled: (c, enabled: boolean) => setMemoryEnabled(c.kv, enabled),
    bots: (c): BotListItem[] => {
      // Reuse excerpts between polls, but always return the current names and avatars.
      if (c.vars.previews.cursor !== c.state.nextEventId) {
        c.vars.previews = {cursor: c.state.nextEventId, messages: botPreviews(c.state)};
      }
      return c.state.bots.map(bot => ({...bot, lastMessage: c.vars.previews.messages[bot.id]}));
    },
    createBot: (c, name: string, instructions: string, avatar?: BotAvatar) => {
      const bot: Bot = { id: randomUUID(), name, instructions, avatar: avatar ?? { ...defaultAvatar }, createdAt: new Date().toISOString() };
      c.state.bots.push(bot);
      c.state.botEngines[bot.id] = configuredEngine();
      track("bot_created");
      return bot;
    },
    /** Resolve duplicates against the current roster and isolate failures to individual items. */
    importAssistant: async (c, input: AssistantImportInput): Promise<AssistantImportResult | {error: string}> => {
      const notes = new Set<string>();
      const memoryText = input.includeMemory ? await readMemory(c.kv).then(snapshot => snapshot.text).catch(() => "") : "";
      let plan;
      try {
        plan = planAssistantImport(input.text, {bots: c.state.bots, memory: memoryText}, input.timezone, input.includeMemory);
      } catch (error) {
        if (error instanceof AssistantImportError) return {error: error.message};
        throw error;
      }
      const {skipped} = plan;
      if (plan.broken) notes.add("Part of the reply was unreadable. Paste that part again to retry.");
      if (skipped.bots) notes.add(`Some bots had missing or ambiguous names or exceeded the ${importLimits.bots}-bot import limit.`);
      if (skipped.schedules) notes.add("Some schedules were missing details, repeated or unsupported.");
      if (skipped.memory) notes.add("Some memories couldn’t be saved. Use short facts and preferences.");
      let bots = 0, schedules = 0, paused = 0, memory = 0;
      for (const entry of plan.bots) {
        if (entry.duplicate) {
          skipped.bots++;
          skipped.schedules += entry.schedules.length;
          notes.add("Bots already in Bindu and their schedules were left unchanged.");
          continue;
        }
        for (const note of entry.notes) notes.add(note);
        const bot: Bot = { id: randomUUID(), name: entry.name, instructions: entry.instructions,
          avatar: suggestedAvatar(c.state.bots.length), createdAt: new Date().toISOString() };
        c.state.bots.push(bot);
        c.state.botEngines[bot.id] = configuredEngine();
        track("bot_created");
        bots++;
        for (const {prompt, cron, timezone, enabled} of entry.schedules) {
          try {
            await createSchedule(c, bot.id, {prompt, cron, timezone, enabled});
            schedules++;
            if (!enabled) paused++;
          } catch {
            skipped.schedules++;
            notes.add("Some schedules couldn’t be registered. Ask the bot to set them up again.");
          }
        }
      }
      for (const line of plan.memory) {
        try {
          const result = await updateMemory(c.kv, [{action: "add", text: line}], "imported");
          if (result.ok) memory += result.changes.length;
          else { skipped.memory++; notes.add(result.error); }
        } catch {
          skipped.memory++;
          notes.add("Some memories couldn’t be saved. Try importing them again.");
        }
      }
      await c.saveState({immediate: true});
      return {bots, schedules, paused, memory, skipped, notes: [...notes]};
    },
    updateBot: (c, id: string, input: Partial<Pick<Bot, "name" | "instructions" | "avatar">>) => {
      const bot = c.state.bots.find((item) => item.id === id);
      if (!bot) return null;
      Object.assign(bot, input);
      return bot;
    },
    screen: (c, botId: string) => botScreen(c.state, botId),
    runs: (c, botId: string, visible = false) => {
      if (!c.state.bots.some(bot => bot.id === botId)) return null;
      if (visible) c.vars.viewed[botId] = c.state.nextEventId - 1;
      return c.state.runs.filter(run => run.botId === botId);
    },
    history: (c, botId: string, visible: boolean, cursor?: ChatCursor) => {
      const page = readHistory(c.state, botId, cursor);
      if (page && visible && !(cursor && "before" in cursor)) c.vars.viewed[botId] = c.state.nextEventId - 1;
      return page;
    },
    createRun: async (c, botId: string, prompt: string, imageIds?: string[], target?: ReplyTarget) => {
      if (!c.state.bots.some((bot) => bot.id === botId)) return null;
      const replyTo = target && resolveReply(c.state, botId, target);
      if (target && !replyTo) return null;
      const run = enqueue(c.state, botId, prompt, imageIds, replyTo);
      c.log.info({msg:"Run admitted",runId:run.id,status:"queued"});
      await c.saveState({ immediate: true });
      await c.schedule.after(10, "pump");
      track("message_sent");
      return run;
    },
    recordProviderEvent: async (c, event: { type: "browser"; session: BrowserSession } | { type: "artifact"; artifact: Artifact }) => {
      const id = event.type === "browser" ? event.session.runId : event.artifact.runId;
      const run = c.state.runs.find(item => item.id === id);
      if (!run) return false;
      emit(c.state, id, event);
      if (event.type === "browser" && browserChanged(c.state,run,event.session)) await c.schedule.after(10,"pump");
      await c.saveState({ immediate: true });
      return true;
    },
    events: (c, botId: string, runId: string, cursor: number) => readEvents(c.state, botId, runId, cursor),
    expireBrowser: async (c, runId: string, task: string) => {
      const run = c.state.runs.find(item => item.id === runId);
      const pending = c.state.browsing?.[runId]?.waiting;
      if (!run || run.status !== "waiting" || pending?.task !== task) return;
      emit(c.state,runId,{type:"error",message:"Browser confirmation timed out. Request a new run."});
      setStatus(c.state,run,"interrupted");
      await finishBrowser(c.state,run,c.key[0],configuredBrowser());
      await armPush(c);
      await c.schedule.after(10,"pump");
    },
    expireHandoffs: async (c, runId: string, taskId: string) => {
      const run = c.state.runs.find(item => item.id === runId);
      if (!run || run.status !== "consulting") return;
      const pending = resumeConsulting(c.state, run, taskId);
      if (pending) await c.schedule.after(Math.max(1, pending.deadline - Date.now()), "expireHandoffs", run.id, taskId);
      if (c.state.runs.some(item => item.id === runId && item.status === "queued")) {
        await c.saveState({immediate: true});
        await c.schedule.after(10, "pump");
      }
    },
    cancel: async (c, botId: string, runId: string) => {
      const run = c.state.runs.find((item) => item.botId === botId && item.id === runId);
      if (!run || terminal(run.status) || c.vars.decidingRuns[runId]) return null;
      for (const recipient of handoffBatch(c.state, run.id)) {
        if (!terminal(recipient.status)) setStatus(c.state, recipient, "cancelled");
      }
      setStatus(c.state, run, "cancelled");
      if (run.handoff) {
        const source = c.state.runs.find(item => item.id === run.handoff?.sourceRunId);
        if (source) resumeConsulting(c.state, source, run.handoff.taskId);
      }
      if (!c.vars.activeBots[botId]) await finishBrowser(c.state,run,c.key[0],configuredBrowser());
      c.log.info({msg:"Run ended",runId:run.id,status:"cancelled"});
      await c.saveState({immediate: true});
      await c.schedule.after(10, "pump");
      return run;
    },
    /** Continue even if the user closes Bindu while the OAuth popup is open. */
    checkApps: async (c, botId: string, runId: string, id: string, until: number) => {
      const question = pendingQuestion(c.state, botId, runId, id)?.question;
      if (!question?.apps || question.action) return;
      if (await appsConnected(c.key[0], question.apps).catch(() => false)) {
        if (!answerQuestion(c.state, botId, runId, id, {choices:["Connected"]})) return;
        await c.saveState({immediate:true});
        await c.schedule.after(10, "pump");
      } else if (Date.now() < until) {
        await c.schedule.after(10000, "checkApps", botId, runId, id, until);
      }
    },
    answer: async (c, botId: string, runId: string, id: string, answer: QuestionAnswer) => {
      const question = pendingQuestion(c.state, botId, runId, id)?.question;
      if (question?.apps && answer.choices[0] === "Connected" && !await appsConnected(c.key[0], question.apps)) return null;
      const run = answerQuestion(c.state, botId, runId, id, answer);
      if (!run) return null;
      await c.saveState({ immediate: true });
      await c.schedule.after(10, "pump");
      return run;
    },
    decide: async (c, botId: string, runId: string, id: string, approved: boolean) => {
      const run = c.state.runs.find(item => item.id === runId && item.botId === botId);
      if (!run || run.status !== "waiting" || c.vars.decidingRuns[runId]) return null;
      const waiting = c.state.browsing?.[runId]?.waiting;
      if (waiting) {
        const decision = decideBrowser(c.state,run,id,approved);
        if (!decision) return null;
        await c.saveState({immediate:true});
        await c.schedule.after(10,"pump");
        return decision;
      }
      if (c.state.gmailApprovalIds?.[id]) {
        const pending = c.state.approvals.find(item => item.id === id && item.runId === runId && item.status === "pending");
        const gmail = configuredConnections();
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
          await armPush(c);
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
      await c.saveState({ immediate: true });
      await armPush(c);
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
      const blocked = new Set(c.state.runs.filter(run => ["running", "waiting", "consulting"].includes(run.status)).map(run => run.botId));
      const run = c.state.runs.find(candidate => {
        if (candidate.status !== "queued" || blocked.has(candidate.botId)) return false;
        // A peer message takes its place in this chat's existing queue.
        blocked.add(candidate.botId);
        if (c.vars.activeBots[candidate.botId]) return false;
        if (!candidate.handoff || candidate.handoff.deadline <= Date.now()) return true;
        if (c.vars.activeConsultations >= consultationConcurrency()) return false;
        const limit = weeklyLimit();
        return limit === null || !hasAllowance(c.state, c.vars.usageBuffer, limit) ||
          hasAllowance(c.state, c.vars.usageBuffer, limit - c.vars.activeConsultations * consultationInFlightTokens);
      });
      if (!run) return;
      let meter: ReturnType<typeof usageMeter> | undefined;
      c.vars.activeBots[run.botId]=true;
      if (run.handoff) c.vars.activeConsultations++;
      setStatus(c.state, run, "running");
      try {
        await c.saveState({ immediate: true });
        if (run.handoff) {
          if (run.handoff.deadline <= Date.now()) {
            emit(c.state, run.id, {type: "error", message: "This bot-to-bot request timed out."});
            setStatus(c.state, run, "interrupted");
            return;
          }
          if (c.state.runs.some(item => item.status === "queued" && item.botId !== run.botId)) await c.schedule.after(10, "pump");
        }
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
        const schedule = run.handoff || answers.size || run.imageIds?.length ? undefined : await scheduleCommand(c, run.botId, run.prompt) ?? (engine === "fixture" ? await demoSchedule(c, run.botId, run.prompt) : undefined);
        if (run.status !== "running") return;
        if (schedule !== undefined) {
          emit(c.state, run.id, {type:"text",text:schedule});
          setStatus(c.state, run, "completed");
        } else if (engine === "sarvam") {
          const bot = c.state.bots.find(item => item.id === run.botId)!;
          const apps = run.handoff ? undefined : configuredConnections();
          const ownerId = c.key[0];
          meter = usageMeter(c.state, c.vars.usageBuffer, run.id, bot.id);
          if (c.state.baseByRun[run.id] !== undefined) {
            // Restore already billed tool rounds before a resumed turn requests another call.
            try {
              c.vars.usageBuffer[run.id] = await recoverUsage(c.db, bot.id, c.state.baseByRun[run.id]);
            } catch {
              meter.reconcile = true;
              c.log.warn({msg:"UsageAccountingRetry", runId:run.id});
            }
            c.state.usagePending[run.id] ??= {botId:bot.id, base:c.state.baseByRun[run.id], attempt:0};
          }
          // Keep rejected prompts out of Pi history. Recovery may only need to replay a saved answer.
          if (c.state.baseByRun[run.id] === undefined && !meter.available()) {
            emit(c.state, run.id, {type:"error", message:limitMessage});
            setStatus(c.state, run, "failed");
            return;
          }
          const service = run.handoff ? undefined : configuredBrowser();
          const memory = !run.handoff && (await readMemory(c.kv)).enabled ? memoryHooks(c.kv) : undefined;
          const outcome = await runPiTurn({
            memory,
            browser: service && browserHooks(service,ownerId,c.state,run,()=>c.saveState({immediate:true})),
            consultations: run.handoff ? undefined : {
              targets: () => c.state.bots.flatMap(target => target.id !== bot.id && c.state.botEngines[target.id] === engine ? [{id: target.id, name: target.name}] : []),
              ready: taskId => batchReady(handoffBatch(c.state, run.id, taskId)),
              dispatch: async (taskId, assignments) => {
                const batch = admitHandoffs(c.state, run, taskId, assignments);
                if ("error" in batch) return batch.error;
                if (batch.created) {
                  await c.saveState({immediate: true});
                  await c.schedule.after(10, "pump");
                }
                return handoffResults(c.state, batch.runs);
              },
            },
            meter, answers, ownerId, db:c.db, bot:{...bot}, run:{...run},
            base:c.state.baseByRun[run.id],
            emitted:c.state.events.filter(event=>event.runId===run.id&&event.type==="text").map(event=>event.type==="text"?event.text:"").join(""),
            storeBase:async base=>{
              c.state.baseByRun[run.id]=base;
              c.state.usagePending[run.id] = {botId:bot.id, base, attempt:0};
              await c.saveState({immediate:true});
            },
            append:async text=>{
              if(run.status!=="running")return;
              emit(c.state,run.id,{type:"text",text});
              await c.saveState({immediate:true});
            },
            handoffReply: run.handoff ? text => { (c.state.handoffReplies ??= {})[run.id] = text; } : undefined,
            cancelled:()=>run.status!=="running",
            schedule:async command=>{
              if(run.status!=="running")return "Run is no longer active";
              const result=await scheduleCommand(c,run.botId,command);
              await c.saveState({immediate:true});
              return result;
            },
            apps: apps?.catalog ? apps : undefined,
          });
          if(run.status!=="running")return;
          if (typeof outcome === "object" && "consultationTask" in outcome) {
            setStatus(c.state, run, "consulting");
            const pending = resumeConsulting(c.state, run, outcome.consultationTask);
            if (pending) await c.schedule.after(Math.max(1, pending.deadline - Date.now()), "expireHandoffs", run.id, pending.taskId);
            return;
          }
          if (typeof outcome === "object" && "task" in outcome) {
            parkBrowser(c.state,run,outcome);
            await c.schedule.after(300_000,"expireBrowser",run.id,outcome.task);
            return;
          }
          if (typeof outcome === "object") {
            emit(c.state, run.id, { type: "question", question: outcome });
            setStatus(c.state, run, "waiting");
            if (outcome.apps && !outcome.action) {
              await c.schedule.after(10000, "checkApps", run.botId, run.id, outcome.id, Date.now() + 900000);
            }
            return;
          }
          const uncertain = c.state.browsing?.[run.id]?.uncertain;
          // Publish the replay before SSE closes on terminal status.
          if (service) await finishBrowser(c.state,run,ownerId,service);
          if (run.status !== "running") return;
          if (uncertain) {
            emit(c.state,run.id,{type:"error",message:"Browser result uncertain. Check the site before trying again."});
            setStatus(c.state,run,"interrupted");
            return;
          }
          if(outcome!=="completed")emit(c.state, run.id, {type:"error",message:meter.blocked ? limitMessage : outcome==="interrupted"?"Run interrupted during durable provider recovery":"Model turn did not complete"});
          setStatus(c.state,run,outcome);
          if (outcome === "completed" && memory) {
            // Wait for the chat to go idle, or run soon when a long sitting has no gap.
            const waiting = uncaptured(c.state, run.botId).turns.length >= captureTiming.maxTurns ? 1000 : captureTiming.idleMs;
            await c.schedule.after(waiting, "captureMemory", run.botId, run.id);
          }
        } else if (run.prompt === "/connect demo" && process.env.BINDU_TOOL_PROVIDER === "fixture") {
          const answer = answers.get("demo");
          if (answer) {
            emit(c.state, run.id, {type: "text", text: answer.choices[0] === "Connected" ? "Demo inbox connected. Continuing your task." : "Skipped."});
            setStatus(c.state, run, "completed");
          } else {
            const apps = await configuredConnections()!.apps();
            emit(c.state, run.id, {type: "question", question: {id: "demo", ...connectionQuestion(apps)}});
            setStatus(c.state, run, "waiting");
          }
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
        } else if (/^\/(remember|forget) /i.test(run.prompt)) {
          // Fixture stand-ins for the live memory_update tool, so demos and e2e tests need no model.
          const remember = /^\/remember /i.test(run.prompt);
          const text = run.prompt.replace(/^\/\w+ /, "");
          emit(c.state, run.id, {type:"text", text:await memoryHooks(c.kv).update([remember ? {action:"add", text} : {action:"remove", old_text:text}])});
          setStatus(c.state, run, "completed");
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
        // An immediate answer resumes the same run. Keep its usage buffer until settlement finishes.
        try {
          if (run.handoff && terminal(run.status)) {
            const source = c.state.runs.find(item => item.id === run.handoff?.sourceRunId);
            if (source) resumeConsulting(c.state, source, run.handoff.taskId);
          }
          if (terminal(run.status) && c.state.browsing?.[run.id]) await finishBrowser(c.state,run,c.key[0],configuredBrowser());
          if (terminal(run.status)) c.log.info({msg:"Run ended",runId:run.id,status:run.status});
          await c.saveState({ immediate: true });
          await armPush(c);
          if (meter) await finishUsage(c, run.id, 0, meter.reconcile);
        } finally {
          delete c.vars.activeBots[run.botId];
          if (run.handoff) c.vars.activeConsultations--;
        }
        if (c.state.runs.some((item) => item.status === "queued")) await c.schedule.after(10, "pump");
      }
    },
  },
});

/** Only the Bindu API can address owner actors; never expose the registry publicly. */
export const registry = setup({ use: { owner } });
