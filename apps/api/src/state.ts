import { track } from "./analytics.js";
import type { BrowserFlow } from "./browser.js";
import { newPushState, queuePush, type PushState } from "./push.js";
import { randomUUID } from "node:crypto";
import { messageParts, type ReplyTarget, type ReplyQuote } from "@bindu/contracts";
import type { Approval, QuestionAnswer, Bot, BotHandoff, BotScreen, ChatCursor, ChatPage, ChatRun, Run, RunEvent, RunStatus, Schedule, ScheduleReceipt } from "../../../packages/contracts/src/index.js";

export type UsageReceipt = { id: string; at: number; botId: string; input: number; output: number };

/** One owner's durable state. Actor keys are derived from verified identities. */
export type OwnerState = {
  push: PushState;
  usage: UsageReceipt[];
  /** Recover a turn from Pi history or a standalone dictation from its receipt. */
  usagePending: Record<string, { attempt: number; retryAt?: number } & (
    { botId: string; base: number } | { dictation: UsageReceipt }
  )>;
  bots: Bot[];
  runs: Run[];
  events: RunEvent[];
  approvals: Approval[];
  browsing?: Record<string, BrowserFlow>;
  /** IDs whose decision must be resolved by the Gmail broker. */
  gmailApprovalIds?: Record<string, true>;
  schedules: Schedule[];
  receipts: ScheduleReceipt[];
  nextEventId: number;
  /** Fixed harness per bot; bases make streamed replay relative to the admitted turn. */
  botEngines: Record<string,"fixture" | "sarvam">;
  baseByRun: Record<string,number>;
  /** Last run per bot already read by background memory capture. */
  memoryCaptured?: Record<string, string>;
  /** Final replies to peer requests, separate from streamed narration. */
  handoffReplies?: Record<string, string>;
};

export const newOwnerState = (): OwnerState => ({
  push: newPushState(),
  usage: [], usagePending: {}, bots: [], runs: [], events: [], approvals: [], schedules: [], receipts: [], nextEventId: 1, botEngines: {}, baseByRun: {}, memoryCaptured: {},
});

export const terminal = (status: RunStatus) =>
  status === "completed" || status === "failed" || status === "cancelled" || status === "interrupted";

type WithoutEnvelope<T> = T extends unknown ? Omit<T, "id" | "runId" | "at"> : never;
type EventPayload = WithoutEnvelope<RunEvent>;

/** Event cursors are monotonic across the owner actor, never message counts. */
export function emit(state: OwnerState, runId: string, payload: EventPayload) {
  state.events.push({ id: state.nextEventId++, runId, at: new Date().toISOString(), ...payload });
}

/** Match the last visible turn of each conversation without fetching or marking chats as viewed. */
export function botPreviews(state: OwnerState) {
  const latest = new Map<string, Run>();
  for (let i = state.runs.length - 1; i >= 0 && latest.size < state.bots.length; i--) {
    const run = state.runs[i];
    if (!latest.has(run.botId)) latest.set(run.botId, run);
  }
  const events = new Map<string, RunEvent[]>();
  for (const run of latest.values()) events.set(run.id, []);
  for (const event of state.events) events.get(event.runId)?.push(event);
  const previews: Record<string, string> = {};
  for (const run of latest.values()) {
    const last = messageParts(events.get(run.id)!).at(-1);
    const text = last && ("text" in last ? last.text : last.question);
    const preview = (text?.trim() || run.prompt || "Image").replace(/\s+/g, " ");
    previews[run.botId] = preview.slice(0, 160);
  }
  return previews;
}

/** Follow browser activity across turns, including actions after a run finished. */
export function botScreen(state: OwnerState, botId: string): BotScreen | null {
  if (!state.bots.some(bot => bot.id === botId)) return null;
  const runs = new Set(state.runs.filter(run => run.botId === botId).map(run => run.id));
  const screen: BotScreen = { artifacts: [] };
  for (const event of state.events) {
    if (!runs.has(event.runId)) continue;
    if (event.type === "browser") screen.session = event.session;
    if (event.type === "artifact") screen.artifacts.push(event.artifact);
  }
  return screen;
}

export function setStatus(state: OwnerState, run: Run, status: RunStatus) {
  run.status = status;
  emit(state, run.id, { type: "status", status });
  if (run.handoff) {
    const progress = status === "interrupted" ? (Date.now() >= run.handoff.deadline ? "timed_out" : "failed")
      : status === "waiting" || status === "consulting" ? "running" : status;
    emit(state, run.handoff.sourceRunId, {type: "consultation", consultation: {
      id: run.id, botId: run.botId, botName: state.bots.find(bot => bot.id === run.botId)?.name ?? "Bot", status: progress,
    }});
  } else queuePush(state, run);
  if (terminal(status)) track(`run_${status}`);
}

/** Resolve only messages from this bot and keep a bounded snapshot across history pages. */
export function resolveReply(state: OwnerState, botId: string, target: ReplyTarget): ReplyQuote | undefined {
  const { runId, eventId } = target;
  const source = state.runs.find(run => run.botId === botId && run.id === runId);
  if (!source) return;
  let text = source.prompt || "Image";
  if (eventId !== undefined) {
    const parts = messageParts(state.events.filter(event => event.runId === runId));
    const part = parts.find(item => "eventId" in item && item.eventId === eventId);
    if (!part || !("text" in part)) return;
    text = part.text;
  }
  return { ...target, ...(eventId === undefined && source.handoff ? {sender: source.handoff.sourceBotName} : {}), text: text.length > 2000 ? text.slice(0, 2000) + "…" : text };
}

export function enqueue(state: OwnerState, botId: string, prompt: string, imageIds?: string[], replyTo?: ReplyQuote, handoff?: BotHandoff): Run {
  if (!state.bots.some((bot) => bot.id === botId)) throw new Error("Bot not found");
  const run: Run = { id: randomUUID(), botId, prompt, ...(replyTo ? { replyTo } : {}), ...(imageIds?.length ? {imageIds} : {}), ...(handoff ? {handoff} : {}), createdAt: new Date().toISOString(), status: "queued" };
  state.runs.push(run);
  setStatus(state, run, "queued");
  return run;
}

/** Never enqueue a second run when Rivet redelivers a cron occurrence. */
export function dispatchOccurrence(state: OwnerState, scheduleId: string, scheduledAt: number) {
  const schedule = state.schedules.find((item) => item.id === scheduleId && item.enabled);
  if (!schedule) return null;
  const occurrenceId = String(scheduledAt);
  const previous = state.receipts.find((item) => item.scheduleId === scheduleId && item.occurrenceId === occurrenceId);
  if (previous) return previous;
  const run = enqueue(state, schedule.botId, schedule.prompt);
  const receipt: ScheduleReceipt = { scheduleId, occurrenceId, runId: run.id };
  state.receipts.push(receipt);
  schedule.lastRunId = run.id;
  track("scheduled_run_queued");
  return receipt;
}

export function validateTimezone(timezone: string) {
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }); }
  catch { throw new Error("Invalid timezone"); }
}

/** Page by journal order so equal timestamps and newly appended turns cannot move a boundary. */
export function readHistory(state: OwnerState, botId: string, cursor?: ChatCursor): ChatPage | null {
  if (!state.bots.some(bot => bot.id === botId)) return null;
  const forward = cursor && "after" in cursor;
  const boundary = cursor && (forward ? cursor.after : cursor.before);
  let index = state.runs.length;
  if (cursor) {
    // Most requests poll just past the latest turn.
    while (--index >= 0 && state.runs[index].id !== boundary) continue;
    if (index < 0 || state.runs[index].botId !== botId) return null;
  }

  const runs: Run[] = [];
  const limit = 20;
  let before: string | undefined;
  // Preserve the first turn's timestamp grouping when the previous page is prepended.
  let previousCreatedAt: string | undefined;
  for (let i = forward ? index + 1 : index - 1; i >= 0 && i < state.runs.length; i += forward ? 1 : -1) {
    const run = state.runs[i];
    if (run.botId !== botId) continue;
    if (runs.length === limit) {
      if (!forward) {
        before = runs.at(-1)!.id;
        previousCreatedAt = run.createdAt;
      }
      break;
    }
    runs.push(run);
  }
  if (!runs.length) return { runs: [] };
  if (!forward) runs.reverse();
  const page = new Map<string, ChatRun>(runs.map(run => [run.id, { ...run, events: [] }]));
  // Receipts survive schedule edits and deletion, including for older history pages.
  for (const receipt of state.receipts) {
    const run = page.get(receipt.runId);
    if (run) run.scheduled = true;
  }
  for (const event of state.events) page.get(event.runId)?.events?.push(event);
  return { runs: [...page.values()], before, previousCreatedAt };
}

export function readEvents(state: OwnerState, botId: string, runId: string, cursor: number) {
  const run = state.runs.find((item) => item.id === runId && item.botId === botId);
  return run ? { run, events: state.events.filter((event) => event.runId === runId && event.id > cursor) } : null;
}

/** Pending approvals cannot be decided twice or after their turn ends. */
export function decideApproval(state: OwnerState, botId: string, runId: string, id: string, approved: boolean) {
  const run = state.runs.find((item) => item.id === runId && item.botId === botId);
  const approval = state.approvals.find((item) => item.id === id && item.runId === runId);
  if (!run || !approval || approval.status !== "pending" || run.status !== "waiting") return null;
  approval.status = approved ? "approved" : "denied";
  emit(state, runId, { type: "approval", approval: { ...approval } });
  return approval;
}

/** Only the latest unanswered tool on this owner's waiting turn can resume it. */
export function pendingQuestion(state: OwnerState, botId: string, runId: string, id: string) {
  const run = state.runs.find(item => item.botId === botId && item.id === runId);
  if (run?.status !== "waiting") return;
  const event = state.events.filter(item => item.runId === runId &&
    (item.type === "question" || item.type === "answer" || item.type === "approval")).at(-1);
  if (event?.type === "question" && event.question.id === id) return {run, question: event.question};
}

/** Record one validated answer before the actor resumes this same run. */
export function answerQuestion(state: OwnerState, botId: string, runId: string, id: string, answer: QuestionAnswer) {
  const pending = pendingQuestion(state, botId, runId, id);
  if (!pending) return null;
  const {run, question} = pending;
  if (question.apps && (answer.custom || answer.choices.length !== 1)) return null;
  const { choices, custom } = answer;
  const count = choices.length + (custom?.trim() ? 1 : 0);
  if (!count || (!question.multiple && count > 1) || new Set(choices).size !== choices.length ||
      choices.some(choice => !question.options.includes(choice))) return null;
  emit(state, runId, { type: "answer", questionId: id, answer });
  setStatus(state, run, "queued");
  return run;
}
