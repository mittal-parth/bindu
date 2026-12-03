"use client";
/** A durable run ID is created before subscription. Navigating away never cancels the run. */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowUp, LoaderCircle, Monitor, Plug, ShieldCheck, Square } from "lucide-react";
import { type ApiClient, botPath, post, runPath, message, ApiError } from "@/lib/api";
import type { Approval, Bot, Run } from "@/lib/contracts";
import { terminalStatuses, useRunEvents } from "@/lib/use-run-events";
import { BotAvatar } from "./bot-avatar";
import { defaultAvatar } from "@bindu/contracts/avatar";
import { BrowserPanel } from "./browser-panel";
import { SchedulesPanel } from "./schedules-panel";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "./ui/dialog";
import { ConnectionPanel } from "./connection-panel";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";
import { Conversation, ConversationContent, ConversationEmptyState, ConversationScrollButton } from "./ai-elements/conversation";
import { Message, MessageContent, MessageResponse } from "./ai-elements/message";

export function Chat({ api, bot, fixture, showDetails, onCloseDetails, onPreview }: { api: ApiClient; bot: Bot; fixture: boolean; showDetails: boolean; onCloseDetails: () => void; onPreview: (preview: string) => void }) {
  const [runs, setRuns] = useState<Run[]>();
  const [prompt, setPrompt] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [connections, setConnections] = useState(false);
  const [screenOpen, setScreenOpen] = useState(false);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const path = `${botPath(bot.id)}/runs`;
  // Poll only the inexpensive run index, so a newly fired schedule appears
  // even if the conversation is already open. Each run's events use SSE.
  useEffect(() => {
    const controller = new AbortController();
    let inFlight = false;
    async function load() {
      if (inFlight) return;
      inFlight = true;
      try {
        const rows = await api.json<Run[]>(path, { signal: controller.signal });
        if (!controller.signal.aborted) setRuns((existing) => {
          // A response started before POST may omit the newly acknowledged run.
          const byId = new Map((existing ?? []).map((run) => [run.id, run]));
          for (const row of rows) byId.set(row.id, row);
          return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        });
      } catch (cause) {
        if (!controller.signal.aborted) setError(message(cause));
      } finally { inFlight = false; }
    }
    void load();
    const interval = setInterval(() => void load(), 2200);
    return () => { controller.abort(); clearInterval(interval); };
  }, [api, path]);
  const newest = runs?.at(-1);
  useEffect(() => {
    if (newest) onPreview(newest.prompt);
    // A parent callback changes when the preview changes; only publish when the run changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newest?.id, newest?.prompt]);
  async function send(event?: FormEvent) {
    event?.preventDefault();
    if (pending || !prompt.trim()) return;
    const text = prompt.trim();
    setPending(true); setError(undefined);
    try {
      const run = await api.json<Run>(path, post({ prompt: text }));
      setRuns((previous) => (previous ?? []).some((item) => item.id === run.id) ? previous : [...(previous ?? []), run]);
      setPrompt("");
    } catch (cause) { setError(message(cause)); }
    finally { setPending(false); promptRef.current?.focus(); }
  }
  return <>
  <section aria-label={`Chat with ${bot.name}`} className="flex min-w-0 flex-1 flex-col">
    <Conversation className="min-h-0">
      {runs?.length === 0 && !pending ? <ConversationEmptyState icon={<BotAvatar avatar={bot.avatar ?? defaultAvatar} size={64} />} title={`Say hello to ${bot.name}`} description="Ask anything. Your bot can keep working after you close this tab." /> :
        <ConversationContent className="mx-auto w-full max-w-3xl gap-8 px-4 py-6">
          {runs === undefined && !error && <p className="text-center text-sm text-muted-foreground">Loading conversation…</p>}
          {runs?.map((run) => <RunCard key={run.id} api={api} bot={bot} run={run} />)}
          {pending && <ThinkingIndicator bot={bot} state="thinking" label="Thinking…" />}
          {connections && <ConnectionPanel api={api} fixture={fixture} onClose={() => setConnections(false)} />}
        </ConversationContent>}
      <ConversationScrollButton aria-label="Scroll to latest message" />
    </Conversation>
    <div className="mx-auto w-full max-w-3xl shrink-0 px-4 pb-4 pt-2">
      {error && <p role="alert" className="mb-2 text-sm text-destructive">{error}</p>}
      {/* A fixture connection card must remain reachable even before a first turn. */}
      {connections && runs?.length === 0 && <ConnectionPanel api={api} fixture={fixture} onClose={() => setConnections(false)} />}
      <form onSubmit={send} className="rounded-2xl border bg-card p-2 shadow-xs focus-within:ring-1 focus-within:ring-ring">
        <Textarea ref={promptRef} aria-label="Message" maxLength={20000} placeholder={`Message ${bot.name}…`} value={prompt} onChange={(event) => setPrompt(event.target.value)} className="max-h-48 min-h-14 resize-none border-none bg-transparent shadow-none focus-visible:ring-0 dark:bg-transparent" onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); }
        }} />
        <div className="flex items-center justify-between gap-2 px-1 pb-1">
          <Button aria-expanded={connections} variant="ghost" type="button" onClick={() => setConnections(!connections)}><Plug /> Connections</Button>
          <Button aria-label="Send message" type="submit" size="icon-lg" className="rounded-full" disabled={pending || !prompt.trim()}>{pending ? <LoaderCircle className="animate-spin" /> : <ArrowUp />}</Button>
        </div>
      </form>
      <p className="mt-2 text-center text-[11px] text-muted-foreground">Bindu keeps working even when you leave.</p>
    </div>
  </section>
  {showDetails && <SchedulesPanel api={api} bot={bot} onClose={onCloseDetails}>
    <div className="border-t px-4 py-4">
      <h2 className="mb-2 text-sm font-semibold">Screen</h2>
      <Button className="w-full justify-start" variant="outline" onClick={() => setScreenOpen(true)}><Monitor /> See bot’s screen</Button>
    </div>
  </SchedulesPanel>}
  {screenOpen && <ScreenDialog api={api} bot={bot} runs={runs ?? []} fixture={fixture} onClose={() => setScreenOpen(false)} />}
  </>;
}

function ScreenDialog({ api, bot, runs, fixture, onClose }: { api: ApiClient; bot: Bot; runs: Run[]; fixture: boolean; onClose: () => void }) {
  const [selectedId, setSelectedId] = useState<string | undefined>(runs.at(-1)?.id);
  const selected = runs.find((run) => run.id === selectedId) ?? runs.at(-1);
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="flex h-svh w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none p-0 sm:max-w-none">
      <DialogHeader className="shrink-0 border-b px-5 py-3 pr-12">
        <DialogTitle>{bot.name}’s screen</DialogTitle>
        <DialogDescription>Watch your bot work, or take control when needed.</DialogDescription>
        {runs.length > 1 && <select aria-label="Browser run" className="mt-2 max-w-sm truncate rounded-md border bg-background px-2 py-1 text-sm" value={selected?.id ?? ""} onChange={(event) => setSelectedId(event.target.value)}>
          {[...runs].reverse().map((run) => <option key={run.id} value={run.id}>{run.prompt.slice(0,100)}</option>)}
        </select>}
      </DialogHeader>
      {selected ? <ScreenRun key={selected.id} api={api} run={selected} fixture={fixture} /> : <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">Send a message to start working with your bot.</div>}
    </DialogContent>
  </Dialog>;
}

function ScreenRun({ api, run, fixture }: { api: ApiClient; run: Run; fixture: boolean }) {
  const { events, connection } = useRunEvents(api, run);
  const sessions = events.flatMap((event) => event.type === "browser" ? [event.session] : []);
  const artifacts = events.flatMap((event) => event.type === "artifact" ? [event.artifact] : []);
  if (connection === "connecting" && !events.length) return <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">Loading screen…</div>;
  return <BrowserPanel api={api} run={run} initialSession={sessions.at(-1)} initialArtifacts={artifacts} fixture={fixture} />;
}

/** A separate animated activity line under the last message, independent of the pointer. */
function ThinkingIndicator({ bot, state, label, children }: { bot: Bot; state: "thinking" | "working" | "waiting"; label: string; children?: React.ReactNode }) {
  const [look, setLook] = useState({x:0,y:0});
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setInterval(() => setLook({x:Math.random()*2-1,y:Math.random()*1.2-0.6}), 1400);
    return () => window.clearInterval(timer);
  }, []);
  return <div role="status" data-testid="turn-activity" data-activity-state={state} data-look={`${look.x.toFixed(2)},${look.y.toFixed(2)}`} className="flex flex-wrap items-center gap-2.5 text-sm text-muted-foreground">
    <BotAvatar avatar={bot.avatar ?? defaultAvatar} size={40} state={state === "thinking" ? "idle" : state} followPointer={false} lookAt={look} />
    <span>{label}</span>{children}
  </div>;
}

function RunCard({ api, bot, run }: { api: ApiClient; bot: Bot; run: Run }) {
  const { events, connection, failure } = useRunEvents(api, run);
  const [actionError, setActionError] = useState<string>();
  const [stopping, setStopping] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, Approval>>();
  const text = events.flatMap((event) => event.type === "text" ? [event.text] : []).join("");
  const status = events.findLast((event) => event.type === "status");
  const currentStatus = status?.type === "status" ? status.status : run.status;
  const approvals = new Map<string, Approval>();
  for (const event of events) if (event.type === "approval") approvals.set(event.approval.id, event.approval);
  for (const approval of Object.values(overrides ?? {})) if (approvals.get(approval.id)?.status === "pending") approvals.set(approval.id, approval);
  const errors = events.flatMap((event) => event.type === "error" ? [event.message] : []);
  const terminal = terminalStatuses.has(currentStatus);
  async function stop() {
    setStopping(true);
    try { await api.json<Run>(`${runPath(bot.id, run.id)}/cancel`, post()); }
    catch (cause) { setActionError(message(cause)); }
    finally { setStopping(false); }
  }
  async function decide(approval: Approval, approved: boolean) {
    const updated = await api.json<Approval>(`${runPath(bot.id, run.id)}/approvals/${encodeURIComponent(approval.id)}`, post({ approved }));
    setOverrides((current) => ({ ...(current ?? {}), [updated.id]: updated }));
  }
  return <article id={`run-${run.id}`} className="scroll-mt-4 space-y-4">
    <Message from="user"><MessageContent className="whitespace-pre-wrap break-words">{run.prompt}</MessageContent></Message>
    {(text || approvals.size > 0 || terminal) && <div className="flex items-start gap-2.5">
      <BotAvatar avatar={bot.avatar ?? defaultAvatar} size={30} />
      <div className="min-w-0 flex-1 space-y-3">
        <div className="flex items-baseline gap-2"><span className="text-sm font-semibold">{bot.name}</span><time dateTime={run.createdAt} className="text-xs text-muted-foreground">{new Date(run.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time></div>
        {text && <Message from="assistant">
          <MessageContent className="max-w-full" data-testid="assistant-reply">
            <MessageResponse streaming={!terminal}>{text}</MessageResponse>
          </MessageContent>
        </Message>}
        {Array.from(approvals.values()).map((approval) => <ApprovalCard key={approval.id} approval={approval} decide={(approved) => decide(approval, approved)} />)}
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {terminal && currentStatus !== "completed" && <span className="capitalize">{currentStatus}</span>}
          {connection === "reconnecting" && <span>Reconnecting…</span>}
          {connection === "connecting" && terminal && !text && <span>Loading reply…</span>}
        </div>
        {(errors.length > 0 || failure || actionError) && <div role="alert" className="text-sm text-destructive">{[...errors, failure, actionError].filter(Boolean).join(" ")}</div>}
      </div>
    </div>}
    {!terminal && <ThinkingIndicator bot={bot}
      state={currentStatus === "waiting" ? "waiting" : text ? "working" : "thinking"}
      label={currentStatus === "waiting" ? "Waiting for your response" : currentStatus === "queued" ? "Getting ready…" : text ? "Working…" : "Thinking…"}>
      <Button variant="ghost" size="xs" onClick={() => void stop()} disabled={stopping} aria-label="Cancel run"><Square /> Stop</Button>
    </ThinkingIndicator>}
  </article>;
}

function ApprovalCard({ approval, decide }: { approval: Approval; decide: (approved: boolean) => Promise<void> }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  async function answer(approved: boolean) {
    setPending(true); setError(undefined);
    try { await decide(approved); }
    catch (cause) { setError(cause instanceof ApiError && cause.status === 409 ? "This approval is no longer pending." : message(cause)); }
    finally { setPending(false); }
  }
  return <section aria-label="Approval required" className="max-w-lg rounded-xl border bg-card p-3 text-sm">
    <h3 className="flex items-center gap-2 font-semibold"><ShieldCheck className="size-4" /> Approval {approval.status === "pending" ? "required" : approval.status}</h3>
    <p className="my-2 text-muted-foreground break-words">{approval.summary}</p>
    {approval.preview !== undefined && <pre className="my-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-2 font-sans">{approval.preview}</pre>}
    {approval.status === "pending" && <div className="flex gap-2"><Button disabled={pending} variant="outline" onClick={() => void answer(false)}>Deny</Button><Button disabled={pending} onClick={() => void answer(true)}>Approve</Button></div>}
    {error && <p role="alert" className="mt-2 text-destructive">{error}</p>}
  </section>;
}
