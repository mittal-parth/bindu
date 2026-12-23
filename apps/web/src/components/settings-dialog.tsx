"use client";
/** Profile settings for account usage, shared memory and device notifications. */
import { Tabs } from "radix-ui";
import { PenUnderline } from "./bindu-art";
import { NotificationsPanel } from "./notifications";
import { MemoryPanel } from "./memory-panel";
import { useEffect, useState } from "react";
import type { PlanPercent, PlanUsage } from "@bindu/contracts";
import type { ApiClient } from "@/lib/api";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";

const weekday = new Intl.DateTimeFormat(undefined, {weekday: "short"});
const value = (percent: PlanPercent) => percent === "<0.1" ? 0.1 : percent;

/** Use the server snapshot time so client clock skew cannot change the countdown. */
function recoveryTime(at: number, now: number) {
  const minutes = Math.max(1, Math.ceil((at - now) / 60_000));
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return Math.floor(hours / 24) + "d " + hours % 24 + "h";
  return hours ? hours + "h" + (minutes % 60 ? " " + minutes % 60 + "m" : "") : minutes + "m";
}

export function SettingsDialog({api, onClose}: {api: ApiClient; onClose(): void}) {
  const [busy, setBusy] = useState(false);
  // Three tabs share a phone-width row, so icons drop out on narrow screens.
  const tab = "flex h-10 min-w-0 items-center justify-center gap-1.5 rounded-full px-2 text-sm font-medium max-[420px]:[&_svg]:hidden text-muted-foreground data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm data-[state=active]:[&_svg]:fill-(--sun)";
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto rounded-3xl sm:max-w-md sm:p-6">
      <DialogHeader className="text-left">
        <DialogTitle className="mb-1 text-lg"><PenUnderline>Settings</PenUnderline></DialogTitle>
        <DialogDescription className="sr-only">Review weekly usage, manage what your bots remember, and manage notifications on this device.</DialogDescription>
      </DialogHeader>
      <Tabs.Root defaultValue="usage" className="min-w-0 space-y-4">
        <Tabs.List aria-label="Settings" className="grid grid-cols-3 rounded-full bg-muted p-1">
          <Tabs.Trigger value="usage" className={tab} disabled={busy}>
            <svg aria-hidden viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
              <path d="M2 20l.4-8 4-.4.2 8.2zM10 20 9.5 4l4.8-.4.2 16.1zM18 20l-.3-11 4.2.3.1 10.5z"/>
            </svg>
            Usage
          </Tabs.Trigger>
          <Tabs.Trigger value="memory" className={tab} disabled={busy}>
            <svg aria-hidden viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 4h11l3 3v13H5zM9 9h6M9 13h6M9 17h3"/>
            </svg>
            Memory
          </Tabs.Trigger>
          <Tabs.Trigger value="notifications" className={tab}>
            <svg aria-hidden viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 18q3-4 3-8c0-7 11-8 12-1q.4 5 3 7.5zM10 20.5q2 3 5-.5M3 5l-1 2m17-4 2 2"/>
            </svg>
            Notifications
          </Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="usage"><UsagePanel api={api} /></Tabs.Content>
        <Tabs.Content value="memory"><MemoryPanel api={api} busy={busy} setBusy={setBusy} /></Tabs.Content>
        <Tabs.Content value="notifications"><NotificationsPanel api={api} busy={busy} setBusy={setBusy} /></Tabs.Content>
      </Tabs.Root>
    </DialogContent>
  </Dialog>;
}

function UsagePanel({api}: {api: ApiClient}) {
  const [usage, setUsage] = useState<PlanUsage>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const data = await api.json<PlanUsage>("/usage", {signal: controller.signal});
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
  return <>
    {failed && <p role="alert" className="text-sm text-destructive">Couldn’t refresh usage. Retrying shortly.</p>}
    {usage ? <Breakdown {...usage} /> : !failed && <p role="status">Loading usage…</p>}
  </>;
}

function Breakdown(usage: PlanUsage) {
  const [byBot, setByBot] = useState(false);
  if (usage.percent === null) return <p className="text-sm">Your plan includes unlimited usage.</p>;
  const {percent, days, bots, nextRecovery} = usage;
  const peak = Math.max(...days.map(day => value(day.percent)));
  return <div className="min-w-0 space-y-5 text-sm tabular-nums">
    <section className="space-y-3 rounded-xl bg-muted/60 p-4">
      <h3 className="font-medium">Weekly usage</h3>
      <p className="text-muted-foreground"><strong className="text-3xl font-medium tracking-tight text-foreground">{percent}%</strong> used</p>
      <div className="h-1.5 overflow-hidden rounded-full bg-foreground/10" role="progressbar" aria-label="Weekly usage"
        aria-valuenow={value(percent)} aria-valuetext={percent + "% used"} aria-valuemax={100}>
        <div className="h-full rounded-full bg-(--print)" style={{width: value(percent) + "%", minWidth: percent ? 3 : 0}} />
      </div>
      <p className="text-xs text-muted-foreground">{nextRecovery
        ? "More usage available in " + recoveryTime(nextRecovery, days[6].end)
        : "No usage in the last 7 days."}</p>
    </section>
    {percent !== 0 && <section className="space-y-4 px-1">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">Last 7 days</h3>
        <div role="group" aria-label="Usage breakdown" className="flex rounded-full bg-muted p-1">
          {["By day", "By bot"].map((label, i) => <button key={label} aria-pressed={byBot === (i === 1)}
            className="rounded-full px-3 py-1.5 text-xs text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
            onClick={() => setByBot(i === 1)}>{label}</button>)}
        </div>
      </div>
      {byBot ? <ul className="space-y-3">
        {bots.map(bot => <li key={bot.id} className="flex items-center justify-between gap-3">
          <span className="truncate">{bot.name}</span><span>{bot.percent}%</span>
        </li>)}
      </ul> : <ul className="flex gap-1">
        {days.map(({end, percent}) => <li key={end} className="flex min-w-0 flex-1 flex-col items-center gap-2 text-[11px]">
          <span>{percent}%</span>
          <span className="flex h-20 w-1/2 items-end rounded-sm bg-muted/60">
            <span className="w-full rounded-sm bg-(--print)" style={{height: value(percent) / peak * 100 + "%", minHeight: percent ? 3 : 0}} />
          </span>
          <span className="text-muted-foreground">{weekday.format(end)}</span>
        </li>)}
      </ul>}
      <p className="text-xs text-muted-foreground">Share of your weekly allowance across chats and scheduled tasks.</p>
    </section>}
  </div>;
}
