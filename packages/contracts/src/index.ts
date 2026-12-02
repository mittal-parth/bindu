/** Shared web/API payloads for the Bindu pilot. */
import type { BotAvatar } from "./avatar.js";

/** Detect social OAuth in the AMR claim of a previously verified Supabase token. */
export function hasSupabaseOAuthMethod(amr: unknown): boolean {
  return Array.isArray(amr) && amr.some(
    (entry: unknown) => typeof entry === "object" && entry !== null && "method" in entry && entry.method === "oauth",
  );
}
export type Bot = { id: string; name: string; instructions: string; createdAt: string; avatar?: BotAvatar };
export type RunStatus = "queued" | "running" | "waiting" | "completed" | "failed" | "cancelled" | "interrupted";
export type Run = { id: string; botId: string; prompt: string; status: RunStatus; createdAt: string };
export type Approval = {
  id: string;
  runId: string;
  summary: string;
  status: "pending" | "approved" | "denied" | "stale" | "uncertain";
  preview?: string;
};
export type Connection = {
  id: string;
  app: "fixture-inbox" | "gmail";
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
export type RunEvent = { id: number; runId: string; at: string } & (
  | { type: "status"; status: RunStatus }
  | { type: "text"; text: string }
  | { type: "approval"; approval: Approval }
  | { type: "browser"; session: BrowserSession }
  | { type: "artifact"; artifact: Artifact }
  | { type: "error"; message: string }
);
