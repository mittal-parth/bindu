"use client";
/** Profile preferences and bot management in Bindu’s Doodle workbench. */
import { useQuery } from "@tanstack/react-query";
import type { Account } from "@/lib/supabase/gate";
import { comboFor, formatCombo, saveRequireModifier, saveSpellCheck, useApple, useRequireModifier, useSpellCheck } from "@/lib/shortcuts";
import { Button } from "./ui/button";
import { Switch } from "./ui/switch";
import { ThemeToggle } from "./theme-toggle";
import { WebUpdatesPanel } from "./update-button";
import { Tabs } from "radix-ui";
import { PenIcon, PenUnderline } from "./bindu-art";
import { NotificationsPanel } from "./notifications";
import { MemoryPanel } from "./memory-panel";
import { useRef, useState, useSyncExternalStore } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { PlanPercent, PlanUsage } from "@bindu/contracts";
import type { ApiClient } from "@/lib/api";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";

const weekday = new Intl.DateTimeFormat(undefined, {weekday: "short"});
const value = (percent: PlanPercent) => percent === "<0.1" ? 0.1 : percent;

/** Use the server snapshot time so client clock skew cannot change the countdown. */
function recoveryTime(at: number, now: number) {
  const minutes = Math.max(1, Math.ceil((at - now) / 60_000));
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return Math.floor(hours / 24) + "d " + hours % 24 + "h";
  return hours ? hours + "h" + (minutes % 60 ? " " + minutes % 60 + "m" : "") : minutes + "m";
}

const sections = {
  general: "General", account: "Account", usage: "Usage",
  bots: "Bots", memory: "Memory", notifications: "Notifications",
} as const;
type Section = keyof typeof sections;

type SettingsProps = {
  api: ApiClient;
  account: Account;
  initial: Section;
  onSignOut(): void;
  onShortcuts(): void;
  onImport(): void;
  onClose(): void;
};

const group = "divide-y rounded-2xl border bg-muted/45 px-4";
const row = "flex min-h-16 items-center justify-between gap-3 py-3";
const caption = "mb-2 px-1 text-[13px] font-medium text-muted-foreground";
const action = "h-10 rounded-full bg-background px-4";

const keys = Object.keys(sections) as Section[];

function subscribeToWidth(onChange: () => void) {
  const media = window.matchMedia("(width < 48rem)");
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

/** Keep the chat and draft mounted while moving between settings and subdialogs. */
export function SettingsDialog({api, account, initial, onClose, onImport, onShortcuts, onSignOut}: SettingsProps) {
  const [busy, setBusy] = useState(false);
  const mobile = useSyncExternalStore(subscribeToWidth, () => window.matchMedia("(width < 48rem)").matches, () => false);
  const [selected, select] = useState<Section | undefined>(initial === "general" ? undefined : initial);
  const section = selected ?? "general";
  const listTitle = useRef<HTMLHeadingElement>(null);
  const lastRow = useRef<Section | null>(null);
  const apple = useApple();
  const required = useRequireModifier();
  const spelling = useSpellCheck();
  const descriptions: Record<Section, string> = {
    general: "Theme, app updates and typing",
    account: account.name ?? account.label,
    usage: "Weekly activity",
    bots: "Import bots and schedules",
    memory: "What your bots remember",
    notifications: "Alerts on this device",
  };
  const panels = {
    general: <div className="space-y-4 sm:space-y-6">
      <section>
        <h4 className={caption}>Appearance</h4>
        <div className={group}><div className={row}>Theme <ThemeToggle labelled /></div></div>
      </section>
      <section>
        <h4 className={caption}>Updates</h4>
        <div className={group}><WebUpdatesPanel /></div>
      </section>
      <section>
        <h4 className={caption}>Typing</h4>
        <div className={group}>
          <div className={row}>
            <label htmlFor="spelling">Check spelling while typing</label>
            <Switch id="spelling" checked={spelling} onCheckedChange={saveSpellCheck}
              className="data-[state=checked]:bg-(--print) data-[state=unchecked]:bg-muted-foreground/80" />
          </div>
          <div className={row}>
            <label htmlFor="send-modifier" className="space-y-1">
              <span className="block">Send with <span className="whitespace-nowrap font-semibold">{apple ? "⌘ Return" : "Ctrl + Enter"}</span></span>
              <span className="block text-xs text-muted-foreground">When on, Enter adds a new line.</span>
            </label>
            <Switch id="send-modifier" checked={required} onCheckedChange={saveRequireModifier}
              className="data-[state=checked]:bg-(--print) data-[state=unchecked]:bg-muted-foreground/80" />
          </div>
          <div className={row}>
            <span>Keyboard shortcuts</span>
            <Button variant="outline" className={action} aria-label="View keyboard shortcuts" onClick={onShortcuts}>
              View <kbd className="ml-1 font-sans text-xs text-muted-foreground max-sm:hidden">{formatCombo(comboFor("help"), apple)}</kbd>
            </Button>
          </div>
        </div>
      </section>
    </div>,
    account: <>
      <h4 className={caption}>Signed in as</h4>
      <div className={group}>
        <div className={row}>
          <div className="min-w-0 [overflow-wrap:anywhere]">
            {account.name && <div className="font-semibold">{account.name}</div>}
            {account.label}
          </div>
          <Button variant="outline" className={action} onClick={onSignOut}>Sign out</Button>
        </div>
      </div>
    </>,
    bots: <>
      <h4 className={caption}>Import</h4>
      <div className={group}>
        <div className={row}>
          <div>
            <p className="font-medium">Import from another assistant</p>
            <p className="mt-1 text-xs text-muted-foreground">Bring your bots, schedules and memories into Bindu.</p>
          </div>
          <Button className="h-10 rounded-full px-4" onClick={onImport}>Import</Button>
        </div>
        <div className={row}>
          <div>
            <p>Time zone</p>
            <p className="mt-1 text-xs text-muted-foreground">For schedules without a time zone.</p>
          </div>
          <span className="max-w-[48%] shrink-0 text-right text-muted-foreground [overflow-wrap:anywhere]">{Intl.DateTimeFormat().resolvedOptions().timeZone}</span>
        </div>
      </div>
    </>,
    usage: <UsagePanel api={api} />,
    memory: <MemoryPanel api={api} busy={busy} setBusy={setBusy} />,
    notifications: <NotificationsPanel api={api} busy={busy} setBusy={setBusy} />,
  };

  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent onOpenAutoFocus={event => {
      if (mobile && !selected) { event.preventDefault(); listTitle.current?.focus(); }
    }} className="block h-[min(32rem,94dvh)] max-md:[&>button]:top-1.5 max-md:[&>button]:right-1 max-md:[&>button]:size-11 overflow-hidden rounded-3xl bg-background p-0 sm:max-w-md md:h-[min(36rem,94dvh)] md:max-w-[min(50rem,95vw)]">
      <DialogDescription className="sr-only">Manage your account, bots and preferences.</DialogDescription>
      {mobile ? <div className="flex h-full flex-col">
        <DialogTitle ref={listTitle} tabIndex={-1} className={selected ? "sr-only" : "px-5 pt-5 pb-4 text-xl font-semibold tracking-tight outline-none"}>
          <PenUnderline>Settings</PenUnderline>
        </DialogTitle>
        {selected ? <>
          <div className="relative flex h-14 shrink-0 items-center justify-center border-b">
            <Button variant="ghost" size="icon-lg" className="absolute left-1 size-11 rounded-full" disabled={busy}
              aria-label="Back to settings" onClick={() => { lastRow.current = selected; select(undefined); }}>
              <ChevronLeft className="size-5" />
            </Button>
            <h3 className="text-base font-semibold tracking-tight outline-none" tabIndex={-1}
              ref={node => { if (node && lastRow.current) { node.focus(); lastRow.current = null; } }}>{sections[selected]}</h3>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">{panels[selected]}</div>
        </> : <nav aria-label="Settings" className="min-h-0 overflow-y-auto overscroll-contain px-4 pb-4">
          <ul className="divide-y rounded-2xl border bg-sidebar px-3">
            {keys.map(key => <li key={key}>
              <button type="button" aria-label={sections[key]} className="flex min-h-[70px] focus-visible:-outline-offset-2 w-full items-center gap-3 rounded-lg px-1 text-left hover:bg-sidebar-accent/60 active:bg-sidebar-accent"
                ref={node => { if (node && lastRow.current === key) { node.focus(); lastRow.current = null; } }}
                onClick={() => { lastRow.current = key; select(key); }}>
                <PenIcon name={key} className="size-5 shrink-0 text-(--print)" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-medium">{sections[key]}</span>
                  <span className="block truncate text-xs text-muted-foreground">{descriptions[key]}</span>
                </span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </button>
            </li>)}
          </ul>
        </nav>}
      </div> : <Tabs.Root value={section} onValueChange={value => select(value as Section)} orientation="vertical"
        className="flex h-full min-w-0">
        <div className="w-48 shrink-0 border-r bg-sidebar p-3">
          <DialogTitle className="px-3 pt-4 pb-7 text-lg font-semibold tracking-tight">
            <PenUnderline>Settings</PenUnderline>
          </DialogTitle>
          <Tabs.List aria-label="Settings" className="grid gap-1">
            {keys.map(key => <Tabs.Trigger key={key} value={key} disabled={busy && key !== section}
              className="flex h-11 items-center gap-2.5 rounded-xl px-3 text-sm font-medium text-muted-foreground hover:bg-sidebar-accent/60 active:bg-sidebar-accent disabled:opacity-50 data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm data-[state=active]:[&_svg]:text-(--print)">
              <PenIcon name={key} className="size-[18px]" />{sections[key]}
            </Tabs.Trigger>)}
          </Tabs.List>
        </div>
        <div key={section} className="min-w-0 flex-1 overflow-y-auto overscroll-contain p-9 [scrollbar-width:thin]">
          <h3 className="mb-6 text-2xl font-semibold tracking-tight">{sections[section]}</h3>
          {keys.map(key => <Tabs.Content key={key} value={key}>{panels[key]}</Tabs.Content>)}
        </div>
      </Tabs.Root>}
    </DialogContent>
  </Dialog>;
}

/** The profile summary and full breakdown share one per-account snapshot. */
function useUsage(api: ApiClient) {
  return useQuery({
    queryKey: ["usage"],
    queryFn: ({signal}) => api.json<PlanUsage>("/usage", {signal}),
    refetchInterval: 30_000,
    retry: false,
  });
}

export function WeeklyUsage({api}: {api: ApiClient}) {
  const {data, isError} = useUsage(api);
  return <span className="ml-auto text-xs text-muted-foreground tabular-nums">
    {data ? data.percent === null ? "Unlimited" : data.percent + "% used" : isError ? "Unavailable" : "…"}
  </span>;
}

function UsagePanel({api}: {api: ApiClient}) {
  const {data, isError} = useUsage(api);
  return <>
    {isError && <p role="alert" className="text-sm text-destructive">Couldn’t refresh usage. Retrying shortly.</p>}
    {data ? <Breakdown {...data} /> : !isError && <p role="status">Loading usage…</p>}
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
      <div className="flex flex-wrap items-center justify-between gap-2">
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
