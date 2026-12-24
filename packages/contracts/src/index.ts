/** Shared web/API payloads for the Bindu pilot. */
import type { BotAvatar } from "./avatar.js";

export type Bot = { id: string; name: string; instructions: string; createdAt: string; avatar?: BotAvatar };
/** Only the owner’s bot list includes a bounded excerpt of the latest chat message. */
export type BotListItem = Bot & { lastMessage?: string };
export type RunStatus = "queued" | "running" | "waiting" | "consulting" | "completed" | "failed" | "cancelled" | "interrupted";
export const chatImageLimits = { count: 10, bytes: 5 * 1024 * 1024, types: ["image/jpeg", "image/png", "image/webp"] };
/** A prompt belongs to the run itself. An assistant bubble starts at its first text event. */
export type ReplyTarget = { runId: string; eventId?: number };
export type ReplyQuote = ReplyTarget & { text: string; sender?: string };
/** A bot-authored turn keeps its sender and originating request in the receiving chat. */
export type BotHandoff = { sourceRunId: string; sourceBotId: string; sourceBotName: string; taskId: string; deadline: number };
export type Run = { id: string; botId: string; prompt: string; replyTo?: ReplyQuote; imageIds?: string[]; handoff?: BotHandoff; status: RunStatus; createdAt: string };
/** Newly acknowledged turns stream from scratch. History pages include saved events. */
export type ChatRun = Run & { scheduled?: boolean; events?: RunEvent[] };
export type ChatPage = { runs: ChatRun[]; before?: string; previousCreatedAt?: string };
export type ChatCursor = { before: string } | { after: string };
export type ManagedApp = { slug: string; name: string; description: string; categories: string[] };
export type AppAction = { app: string; connectionId: string; tool: string; version: string; preview: string };
export type UserQuestion = { apps?: ManagedApp[]; action?: AppAction; id: string; question: string; options: string[]; multiple: boolean };
export type QuestionAnswer = { choices: string[]; custom?: string };
export type Approval = {
  id: string;
  runId: string;
  summary: string;
  status: "pending" | "approved" | "denied" | "stale" | "uncertain";
  preview?: string;
};
export type Connection = {
  id: string;
  app: string;
  status: "pending" | "connected" | "revoked";
  connectLink?: string;
};
export type DraftApproval = {
  id: string;
  connectionId: string;
  operationId: string;
  summary: string;
  status: Approval["status"];
};
export type Schedule = { id: string; botId: string; prompt: string; cron: string; timezone: string; enabled: boolean; lastRunId?: string; nextRunAt?: string };
export type ScheduleReceipt = { scheduleId: string; occurrenceId: string; runId: string };
export type BrowserSession = { id: string; runId: string; provider?: "agentcore"; status: "automating" | "taken-over" | "closed" | "expired" };
export type Artifact = { id: string; runId: string; kind: "screenshot" | "replay"; contentType: string };
export type BotScreen = { session?: BrowserSession; artifacts: Artifact[] };
/** A specialist's activity in the originating chat, keyed by the recipient turn. */
export type BotConsultation = { id: string | number; botId: string; botName: string; status: "queued" | "running" | "completed" | "failed" | "cancelled" | "timed_out" };
export type RunEvent = { id: number; runId: string; at: string } & (
  | { type: "status"; status: RunStatus }
  | { type: "text"; text: string }
  | { type: "question"; question: UserQuestion }
  | { type: "answer"; questionId: string; answer: QuestionAnswer }
  | { type: "approval"; approval: Approval }
  | { type: "browser"; session: BrowserSession }
  | { type: "artifact"; artifact: Artifact }
  | { type: "consultation"; consultation: BotConsultation }
  | { type: "error"; message: string }
);

/** Use the same bubble boundaries for streaming, history and resolving a reply. */
export function messageParts(events: RunEvent[]) {
  const parts: (UserQuestion | { eventId: number; at: string; text: string })[] = [];
  for (const event of events) {
    if (event.type === "question") parts.push(event.question);
    if (event.type !== "text") continue;
    const previous = parts.at(-1);
    if (previous && "text" in previous) previous.text += event.text;
    else parts.push({ eventId: event.id, at: event.at, text: event.text });
  }
  return parts;
}

/** One user's memory, shared by all of their bots. `version` guards editor saves against newer bot saves. */
export type MemorySnapshot = { text: string; version: number; updatedAt: string | null; enabled: boolean };

/** Rounded shares of the weekly allowance. Exact metering stays on the server. */
export type PlanPercent = number | "<0.1";
export type PlanUsage = { percent: null } | {
  percent: PlanPercent;
  nextRecovery: number | null;
  days: { end: number; percent: PlanPercent }[];
  bots: { id: string; name: string; percent: PlanPercent }[];
};
