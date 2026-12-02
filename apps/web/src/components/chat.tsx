"use client";
/** A durable run ID is created before subscription. Navigating away never cancels the run. */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowUp, LoaderCircle, Plug, ShieldCheck, Square } from "lucide-react";
import { type ApiClient, botPath, post, runPath, message, ApiError } from "@/lib/api";
import type { Approval, Bot, Run } from "@/lib/contracts";
import { terminalStatuses, useRunEvents } from "@/lib/use-run-events";
import { BotAvatar } from "./bot-avatar";
import { defaultAvatar } from "@bindu/contracts/avatar";
import { BrowserPanel } from "./browser-panel";
import { ConnectionPanel } from "./connection-panel";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";
import { Conversation, ConversationContent, ConversationEmptyState, ConversationScrollButton } from "./ai-elements/conversation";
import { Message, MessageContent } from "./ai-elements/message";

export function Chat({ api, bot, fixture, onPreview }: { api: ApiClient; bot: Bot; fixture: boolean; onPreview: (preview: string) => void }) {
  const [runs, setRuns] = useState<Run[]>();
  const [prompt, setPrompt] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [connections, setConnections] = useState(false);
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
  return <section aria-label={`Chat with ${bot.name}`} className="flex min-w-0 flex-1 flex-col">
    <Conversation className="min-h-0">
      {runs?.length === 0 ? <ConversationEmptyState icon={<BotAvatar avatar={bot.avatar ?? defaultAvatar} size={64} />} title={`Say hello to ${bot.name}`} description="Ask anything. Your bot can keep working after you close this tab." /> :
        <ConversationContent className="mx-auto w-full max-w-3xl gap-8 px-4 py-6">
          {runs === undefined && !error && <p className="text-center text-sm text-muted-foreground">Loading conversation…</p>}
          {runs?.map((run) => <RunCard key={run.id} api={api} bot={bot} run={run} fixture={fixture} />)}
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
  </section>;
}

function RunCard({ api, bot, run, fixture }: { api: ApiClient; bot: Bot; run: Run; fixture: boolean }) {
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
  const browserEvents = events.flatMap((event) => event.type === "browser" ? [event.session] : []);
  const artifacts = events.flatMap((event) => event.type === "artifact" ? [event.artifact] : []);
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
    <div className="flex items-start gap-2.5">
      <BotAvatar avatar={bot.avatar ?? defaultAvatar} size={30} state={terminal ? "idle" : currentStatus === "waiting" ? "waiting" : currentStatus === "running" && text ? "working" : "thinking"} />
      <div className="min-w-0 flex-1 space-y-3">
        <div className="flex items-baseline gap-2"><span className="text-sm font-semibold">{bot.name}</span><time dateTime={run.createdAt} className="text-xs text-muted-foreground">{new Date(run.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time></div>
        {text && <Message from="assistant"><MessageContent className="max-w-full whitespace-pre-wrap break-words" data-testid="assistant-reply">{text}</MessageContent></Message>}
        {Array.from(approvals.values()).map((approval) => <ApprovalCard key={approval.id} approval={approval} decide={(approved) => decide(approval, approved)} />)}
        {(fixture || browserEvents.length > 0 || artifacts.length > 0) && <BrowserPanel key={run.id} api={api} run={run} initialSession={browserEvents.at(-1)} initialArtifacts={artifacts} fixture={fixture} />}
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {!terminal && <><span className="turn-status-dot" /><span>{currentStatus === "waiting" ? "Waiting for your response" : currentStatus === "queued" ? "Queued" : text ? "Working…" : "Thinking…"}</span><Button variant="ghost" size="xs" onClick={() => void stop()} disabled={stopping} aria-label="Cancel run"><Square /> Stop</Button></>}
          {terminal && currentStatus !== "completed" && <span className="capitalize">{currentStatus}</span>}
          {connection === "reconnecting" && <span>Reconnecting…</span>}
          {connection === "connecting" && terminal && !text && <span>Loading reply…</span>}
        </div>
        {(errors.length > 0 || failure || actionError) && <div role="alert" className="text-sm text-destructive">{[...errors, failure, actionError].filter(Boolean).join(" ")}</div>}
      </div>
    </div>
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
    {approval.status === "pending" && <div className="flex gap-2"><Button disabled={pending} variant="outline" onClick={() => void answer(false)}>Deny</Button><Button disabled={pending} onClick={() => void answer(true)}>Approve</Button></div>}
    {error && <p role="alert" className="mt-2 text-destructive">{error}</p>}
  </section>;
}
