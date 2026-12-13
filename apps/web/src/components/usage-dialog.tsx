"use client";
/** A rolling snapshot of the account's model calls, including scheduled work. */
import { useEffect, useState } from "react";
import type { TokenUsage } from "@bindu/contracts";
import type { ApiClient } from "@/lib/api";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";

const number = new Intl.NumberFormat();
const compact = new Intl.NumberFormat(undefined, {notation: "compact", maximumFractionDigits: 1});
const date = new Intl.DateTimeFormat(undefined, {month: "short", day: "numeric", hour: "numeric", minute: "2-digit"});

/** Use the server snapshot time so client clock skew cannot change the countdown. */
function recoveryTime(at: number, now: number) {
  const minutes = Math.max(1, Math.ceil((at - now) / 60_000));
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return Math.floor(hours / 24) + "d " + hours % 24 + "h";
  return hours ? hours + "h " + minutes % 60 + "m" : minutes + "m";
}

export function UsageDialog({api, onClose}: {api: ApiClient; onClose(): void}) {
  const [usage, setUsage] = useState<TokenUsage>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const data = await api.json<TokenUsage>("/usage", {signal: controller.signal});
        setUsage(data);
        setFailed(false);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
      if (!controller.signal.aborted) timer = setTimeout(refresh, 30_000);
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [api]);
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Usage</DialogTitle>
        <DialogDescription>Last 7 days across all bots and scheduled tasks</DialogDescription>
      </DialogHeader>
      {failed && <p role="alert" className="text-sm text-destructive">Couldn’t refresh usage. Retrying shortly.</p>}
      {usage ? <Breakdown {...usage} /> : !failed && <p role="status">Loading usage…</p>}
    </DialogContent>
  </Dialog>;
}

function Breakdown({input, output, days, bots, limit, nextRecovery}: TokenUsage) {
  const total = input + output;
  const percent = limit && total / limit * 100;
  const peak = Math.max(1, ...days.map(d => d.input + d.output));
  const [selected, setSelected] = useState<number>();
  const detail = selected === undefined ? undefined : days[selected];
  return <div className="min-w-0 space-y-5 text-sm tabular-nums">
    <section className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span><strong className="text-2xl tracking-tight">{number.format(total)}</strong> tokens</span>
        <span className="font-medium">{percent === null ? "Unlimited" : (percent > 0 && percent < 1 ? "<1" : Math.floor(percent)) + "% used"}</span>
      </div>
      {limit !== null && <>
        <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Tokens used" aria-valuenow={Math.min(total, limit)} aria-valuemax={limit}>
          <div className="h-full rounded-full bg-teal-600 dark:bg-teal-400" style={{width: Math.min(100, percent ?? 0) + "%"}} />
        </div>
        <p>{number.format(Math.max(0, limit - total))} of {number.format(limit)} remaining</p>
      </>}
      <p className="text-xs text-muted-foreground">{limit && nextRecovery
        ? <>More tokens in {recoveryTime(nextRecovery, days[6].end)} · {date.format(nextRecovery)}</>
        : "Each request counts for 7 days."}</p>
    </section>
    <section className="space-y-3 border-t pt-4">
      <h3 className="font-medium">Daily usage</h3>
      <div className="flex gap-1">
        {days.map(({input, output, end}, i) => (
          <button key={i} className="flex min-w-0 flex-1 flex-col items-center gap-1 rounded-md py-1 text-[11px] hover:bg-muted aria-pressed:bg-muted"
            aria-label={date.format(end) + ", " + number.format(input + output) + " tokens"}
            aria-pressed={selected === i} onClick={() => setSelected(selected === i ? undefined : i)}>
            {compact.format(input + output)}
            <span className="flex h-20 w-1/2 flex-col justify-end overflow-hidden rounded-sm bg-muted/50">
              <span className="bg-indigo-400" style={{height: output / peak * 100 + "%"}} />
              <span className="bg-teal-600 dark:bg-teal-400" style={{height: input / peak * 100 + "%"}} />
            </span>
            {new Date(end).toLocaleDateString(undefined, {weekday: "short"})}
          </button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{detail ? "24 hours ending " + date.format(detail.end) : "Select a day to see its input and output tokens."}</p>
      <div className="flex flex-wrap justify-between gap-2 text-xs">
        <span><span className="mr-1 inline-block size-2 rounded-full bg-teal-600 dark:bg-teal-400" />Input {number.format(detail?.input ?? input)}</span>
        <span><span className="mr-1 inline-block size-2 rounded-full bg-indigo-400" />Output {number.format(detail?.output ?? output)}</span>
      </div>
    </section>
    <section className="space-y-2 border-t pt-4">
      <h3 className="font-medium">By bot</h3>
      {!bots.length && <p className="text-muted-foreground">No model usage in the last 7 days.</p>}
      {bots.map(bot => <div key={bot.id} className="flex justify-between gap-3">
        <span className="truncate">{bot.name}</span><span>{number.format(bot.tokens)}</span>
      </div>)}
    </section>
  </div>;
}
