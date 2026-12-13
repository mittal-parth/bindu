"use client";
/** A durable run ID is created before subscription. Navigating away never cancels the run. */
import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { ArrowUp, Paperclip, X, LoaderCircle, Monitor, ShieldCheck, Square } from "lucide-react";
import { type ApiClient, botPath, post, runPath, message, ApiError } from "@/lib/api";
import type { Approval, Bot, BotScreen, Run } from "@/lib/contracts";
import { terminalStatuses, useRunEvents } from "@/lib/use-run-events";
import { BotAvatar } from "./bot-avatar";
import { defaultAvatar } from "@bindu/contracts/avatar";
import { chatImageLimits as limits } from "@bindu/contracts";
import { ImagePreview, PrivateImage } from "./private-image";
import { BrowserPanel } from "./browser-panel";
import { SchedulesPanel } from "./schedules-panel";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "./ui/dialog";
import { useWebHaptics } from "web-haptics/react";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";
import { Conversation, ConversationContent, ConversationEmptyState, ConversationScrollButton } from "./ai-elements/conversation";
import { Message, MessageContent, MessageResponse } from "./ai-elements/message";

export function Chat({ api, bot, fixture, showDetails, onCloseDetails, onPreview }: { api: ApiClient; bot: Bot; fixture: boolean; showDetails: boolean; onCloseDetails: () => void; onPreview: (preview: string) => void }) {
  const [runs, setRuns] = useState<Run[]>();
  const [files, setFiles] = useState<File[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string>();
  const [prompt, setPrompt] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const { trigger } = useWebHaptics();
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
    if (newest) onPreview(newest.prompt || "Image");
    // A parent callback changes when the preview changes; only publish when the run changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newest?.id, newest?.prompt]);
  function attach(list: FileList) {
    if (pending || !list.length) return;
    const next = Array.from(list);
    if (files.length + next.length > limits.count) return setError("Attach up to 10 images per message.");
    if (next.some(file => !limits.types.includes(file.type))) return setError("Choose JPEG, PNG or WebP images.");
    if (next.some(file => file.size > limits.bytes)) return setError("Each image must be 5 MB or smaller.");
    setError(undefined);
    setFiles([...files, ...next]);
  }
  async function send(event?: FormEvent) {
    event?.preventDefault();
    if (pending || (!prompt.trim() && !files.length)) return;
    void trigger("light");
    const text = prompt.trim();
    setPending(true); setError(undefined);
    try {
      const form = new FormData();
      form.append("prompt", text);
      for (const file of files) form.append("images", file);
      const run = await api.json<Run>(path, files.length ? {method:"POST", body:form} : post({prompt:text}));
      setFiles([]);
      setRuns((previous) => (previous ?? []).some((item) => item.id === run.id) ? previous : [...(previous ?? []), run]);
      setPrompt("");
    } catch (cause) { setError(message(cause)); }
    finally { setPending(false); promptRef.current?.focus(); }
  }
  return <>
  <section onDragOver={event => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
    onDrop={event => {
      if (event.dataTransfer.files.length) { event.preventDefault(); attach(event.dataTransfer.files); }
    }} aria-label={`Chat with ${bot.name}`} className="flex min-w-0 flex-1 flex-col">
    <Conversation className="min-h-0">
      {runs?.length === 0 && !pending ? <ConversationEmptyState icon={<BotAvatar avatar={bot.avatar ?? defaultAvatar} size={64} />} title={`Say hello to ${bot.name}`} description="Ask anything. Your bot can keep working after you close this tab." /> :
        <ConversationContent scrollClassName="overflow-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" className="mx-auto w-full max-w-3xl gap-4 px-4 py-6" style={{ "--chat-avatar-color": (bot.avatar ?? defaultAvatar).color } as CSSProperties}>
          {runs === undefined && !error && <p className="chat-loading text-center text-sm text-muted-foreground">Loading conversation…</p>}
          {runs?.map((run) => <RunCard key={run.id} api={api} bot={bot} run={run} onImage={setPreview} />)}
          {pending && <ThinkingIndicator bot={bot} state="thinking" label="Thinking…" />}
        </ConversationContent>}
      <ConversationScrollButton aria-label="Scroll to latest message" />
    </Conversation>
    <div className="mx-auto w-full max-w-3xl shrink-0 px-4 pb-4 pt-2">
      {error && <p role="alert" className="mb-2 text-sm text-destructive">{error}</p>}
      <form onSubmit={send} className="flex flex-wrap items-end gap-1 rounded-2xl border bg-card p-2 shadow-xs focus-within:ring-1 focus-within:ring-ring">
        {files.length > 0 && <div className="flex w-full gap-2 overflow-x-auto p-1">
          {files.map((file,index) => <div key={index} className="relative shrink-0">
            <ImagePreview file={file} />
            <button type="button" disabled={pending} aria-label={`Remove image ${index+1}`}
              className="absolute -right-1 -top-1 rounded-full border bg-background p-1 shadow-sm"
              onClick={() => { setFiles(files.filter((_,i) => i !== index)); setError(undefined); }}><X className="size-3" /></button>
          </div>)}
        </div>}
        <input ref={picker} hidden type="file" multiple accept={limits.types.join(",")} onChange={event => {
          if (event.target.files) attach(event.target.files);
          event.target.value = "";
        }} />
        <Button type="button" variant="ghost" size="icon-lg" className="size-11 rounded-full" aria-label="Attach images"
          title="Attach up to 10 images, 5 MB each" disabled={pending || files.length >= limits.count} onClick={() => picker.current?.click()}><Paperclip /></Button>
        <Textarea ref={promptRef} readOnly={pending} onPaste={event => {
          if (event.clipboardData.files.length) { event.preventDefault(); attach(event.clipboardData.files); }
        }} aria-label="Message" maxLength={20000} placeholder={`Message ${bot.name}…`} value={prompt} onChange={(event) => setPrompt(event.target.value)} className="max-h-48 min-h-11 min-w-0 flex-1 resize-none border-none bg-transparent shadow-none focus-visible:ring-0 dark:bg-transparent" onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); }
        }} />
        <Button aria-label="Send message" type="submit" size="icon-lg" className="size-11 rounded-full" disabled={pending || (!prompt.trim() && !files.length)}>{pending ? <LoaderCircle className="animate-spin" /> : <ArrowUp />}</Button>
      </form>
      <p className="mt-2 text-center text-[11px] text-muted-foreground">Bindu keeps working even when you leave.</p>
    </div>
  </section>
  {preview && <Dialog open onOpenChange={open => { if (!open) setPreview(undefined); }}>
    <DialogContent className="sm:max-w-3xl">
      <DialogTitle>Attached image</DialogTitle>
      <PrivateImage api={api} path={preview} label="Attached image" className="mx-auto max-h-[75svh] object-contain" />
    </DialogContent>
  </Dialog>}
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
  const run = runs.at(-1);
  const [screen, setScreen] = useState<BotScreen>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    api.json<BotScreen>(`${botPath(bot.id)}/screen`, { signal: controller.signal })
      .then(setScreen)
      .catch(cause => { if (!controller.signal.aborted) setError(message(cause)); });
    return () => controller.abort();
  }, [api, bot.id]);
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="flex h-svh w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none p-0 sm:max-w-none">
      <DialogHeader className="shrink-0 border-b px-5 py-3 pr-12">
        <DialogTitle>{bot.name}’s screen</DialogTitle>
        <DialogDescription>Watch your bot work, or take control when needed.</DialogDescription>
      </DialogHeader>
      {error ? <p role="alert" className="p-4 text-destructive">{error}</p> :
        screen && run ? <BrowserPanel api={api} run={run} initialSession={screen.session} initialArtifacts={screen.artifacts} fixture={fixture} /> :
        <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
          {screen ? "Send a message to start working with your bot." : "Loading screen…"}
        </div>}
    </DialogContent>
  </Dialog>;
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

function RunCard({ api, bot, run, onImage }: { api: ApiClient; bot: Bot; run: Run; onImage: (path: string) => void }) {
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
  return <article id={`run-${run.id}`} className="flex scroll-mt-4 flex-col gap-4">
    <Message from="user">
      <MessageContent className="whitespace-pre-wrap bg-[color-mix(in_srgb,var(--chat-avatar-color)_18%,#f4f4f5)] text-zinc-950 dark:bg-[color-mix(in_srgb,var(--chat-avatar-color)_36%,#27272a)] dark:text-zinc-50">
        {run.imageIds && <div className="flex flex-wrap justify-end gap-2">
          {run.imageIds.map((id,index) => {
            const path = `${botPath(bot.id)}/images/${id}`;
            return <button key={id} type="button" aria-label={`Open image ${index+1}`} onClick={() => onImage(path)}>
              <PrivateImage api={api} path={path} label={`Attachment ${index+1}`} className="size-24 rounded-lg object-cover" />
            </button>;
          })}
        </div>}
        {run.prompt}
      </MessageContent>
    </Message>
    {text && <Message from="assistant">
      <span className="sr-only">{bot.name} <time dateTime={run.createdAt}>{new Date(run.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time></span>
      <MessageContent data-testid="assistant-reply">
        <MessageResponse streaming={!terminal}>{text}</MessageResponse>
      </MessageContent>
    </Message>}
    {Array.from(approvals.values()).map((approval) => <ApprovalCard key={approval.id} approval={approval} decide={(approved) => decide(approval, approved)} />)}
    {terminal && currentStatus !== "completed" && <p className="text-xs capitalize text-muted-foreground">{currentStatus}</p>}
    {connection === "reconnecting" && <p className="text-xs text-muted-foreground">Reconnecting…</p>}
    {connection === "connecting" && terminal && !text && <p className="chat-loading text-xs text-muted-foreground">Loading reply…</p>}
    {(errors.length > 0 || failure || actionError) && <div role="alert" className="text-sm text-destructive">{[...errors, failure, actionError].filter(Boolean).join(" ")}</div>}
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
