/** Rolling account allowance, shared by interactive and scheduled model calls. */
import type { PlanUsage, PlanPercent } from "@bindu/contracts";
import type { OwnerState } from "./state.js";

const day = 86_400_000;
const week = 7 * day;
export const limitMessage = "You’ve used your weekly allowance. Open Profile → Usage to see when more becomes available.";

export function weeklyLimit(value = process.env.BINDU_WEEKLY_TOKEN_LIMIT ?? "4000000") {
  if (value === "unlimited") return null;
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new Error("Invalid BINDU_WEEKLY_TOKEN_LIMIT");
  return limit;
}

function recent(state: OwnerState, now: number) {
  return state.usage.filter(entry => entry.at > now - week);
}

/** Check before each provider request, including continuations after tool calls. */
export function usageMeter(state: OwnerState, botId: string, limit = weeklyLimit()) {
  return {
    available() {
      return limit === null || recent(state, Date.now()).reduce((sum, e) => sum + e.input + e.output, 0) < limit;
    },
    blocked: false,
    check() {
      if (!this.available()) {
        this.blocked = true;
        throw new Error(limitMessage);
      }
    },
    record(input: number, output: number) {
      if (!input && !output) return;
      const at = Date.now();
      state.usage = [...recent(state, at), { at, botId, input, output }];
    },
  };
}

export function usageSnapshot(state: OwnerState, now = Date.now(), limit = weeklyLimit()) {
  const days = Array.from({length: 7}, (_, i) => ({ end: now - (6 - i) * day, input: 0, output: 0 }));
  const totals = new Map<string, number>();
  const entries = recent(state, now);
  let input = 0, output = 0;
  for (const entry of entries) {
    const bucket = days[6 - Math.max(0, Math.floor((now - entry.at) / day))];
    bucket.input += entry.input;
    bucket.output += entry.output;
    input += entry.input;
    output += entry.output;
    totals.set(entry.botId, (totals.get(entry.botId) ?? 0) + entry.input + entry.output);
  }
  // A final request can cross the threshold. Show when another call can actually start.
  let remaining = input + output;
  let nextRecovery = null;
  for (const entry of entries) {
    remaining -= entry.input + entry.output;
    if (limit === null || remaining < limit) {
      nextRecovery = entry.at + week;
      break;
    }
  }
  const bots = state.bots.filter(bot => totals.has(bot.id))
    .map(({id, name}) => ({id, name, tokens: totals.get(id)!}))
    .sort((a, b) => b.tokens - a.tokens);
  return { limit, input, output, days, bots, nextRecovery };
}

/** Explicitly select public fields so raw counts never reach the browser. */
export function planUsage(snapshot: ReturnType<typeof usageSnapshot>): PlanUsage {
  const {limit, input, output, nextRecovery, days, bots} = snapshot;
  if (limit === null) return {percent: null};
  const share = (count: number): PlanPercent => {
    const tenths = Math.floor(count * 1000 / limit);
    return count && !tenths ? "<0.1" : Math.min(100, tenths / 10);
  };
  return {
    percent: share(input + output),
    nextRecovery,
    days: days.map(day => ({end: day.end, percent: share(day.input + day.output)})),
    bots: bots.map(({id, name, tokens}) => ({id, name, percent: share(tokens)})),
  };
}
