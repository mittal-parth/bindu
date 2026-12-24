"use client";
/** A durable run ID is created before subscription. Navigating away never cancels the run. */
import { ChatActions } from "./chat-actions";
import { AppQuestion } from "./app-connections";
import { ApprovalCard, QuestionCard } from "./chat-decisions";
import { Dictation } from "./dictation";
import { Fragment, memo, useCallback, useEffect, useEffectEvent, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { X, LoaderCircle, Square } from "lucide-react";
import { type ApiClient, botPath, post, runPath, message } from "@/lib/api";
import type { Approval, Bot, BotScreen, ChatRun, Run, ReplyQuote, QuestionAnswer } from "@/lib/contracts";
import { useChatHistory } from "@/lib/use-chat-history";
import { terminalStatuses, useRunEvents } from "@/lib/use-run-events";
import { BotPortrait, PenIcon } from "./bindu-art";
import { BotAvatar } from "./bot-avatar";
import { defaultAvatar } from "@bindu/contracts/avatar";
import { chatImageLimits as limits, messageParts, type BotConsultation } from "@bindu/contracts";
import { ChatMessage, ReplyPreview } from "./chat-message";
import { messageTime, startsGroup } from "@/lib/message-time";
import { ImagePreview, PrivateImage } from "./private-image";
import { BrowserPanel } from "./browser-panel";
import { SchedulesPanel } from "./schedules-panel";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "./ui/dialog";
import { useWebHaptics } from "web-haptics/react";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";
import { Conversation, ConversationContent, ConversationEmptyState, ConversationScrollButton } from "./ai-elements/conversation";
import { Message, MessageContent, MessageResponse } from "./ai-elements/message";
import { ariaKeys, comboFor, formatCombo, modalOpen, listenForShortcuts, runShortcut, useApple, useRequireModifier, useSpellCheck, type ShortcutId } from "@/lib/shortcuts";

export function Chat({ header, api, bot, fixture, showDetails, onCloseDetails, onRename }: { header: ReactNode; onRename(name: string): Promise<void>; api: ApiClient; bot: Bot; fixture: boolean; showDetails: boolean; onCloseDetails: () => void }) {
  const chat = useRef<HTMLElement>(null);
  const [sendingAt, setSendingAt] = useState<string>();
  const pending = !!sendingAt;
  const history = useChatHistory(api, bot.id, chat, pending);
  const runs = history.data?.runs;
  const [files, setFiles] = useState<File[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string>();
  const [prompt, setPrompt] = useState("");
  const [reply, setReply] = useState<ReplyQuote>();
  const [error, setError] = useState<string>();
  const { trigger } = useWebHaptics();
  const [screenOpen, setScreenOpen] = useState<boolean | BotScreen>(false);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const selectReply = useCallback((quote?: ReplyQuote) => {
    if (quote) void trigger("selection");
    setReply(quote);
    promptRef.current?.focus();
  }, [trigger]);
  const [dictating, setDictating] = useState(false);
  const selection = useRef([0, 0]);
  const finishDictation = useCallback((text?: string, error?: string) => {
    setDictating(false);
    setError(error);
    if (!text) return;
    const [start, end] = selection.current;
    const before = prompt.slice(0, start);
    const after = prompt.slice(end);
    const insert = (/\S$/.test(before) ? " " : "") + text + (/^[^\s.,!?]/.test(after) ? " " : "");
    if (before.length + insert.length + after.length > 20000) return setError("Dictation would exceed the message limit.");
    setPrompt(before + insert + after);
    requestAnimationFrame(() => {
      const cursor = start + insert.length;
      promptRef.current?.focus();
      promptRef.current?.setSelectionRange(cursor, cursor);
    });
  }, [prompt]);
  const apple = useApple();
  const required = useRequireModifier();
  const spelling = useSpellCheck();
  const [notice, setNotice] = useState<string>();
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 1800);
    return () => clearTimeout(timer);
  }, [notice]);
  const unlessModal = (action: () => boolean | void) => () => modalOpen() ? false : action();
  const handleShortcut = useEffectEvent((id: ShortcutId, event: KeyboardEvent) => runShortcut({
    focusInput: unlessModal(() => { promptRef.current?.focus(); }),
    attach: unlessModal(() => {
      if (pending || dictating || files.length >= limits.count) return false;
      picker.current?.click();
    }),
    copyReply: unlessModal(() => {
      // Copy the raw reply, as the message menu's Copy does, rather than the rendered text.
      const text = [...(chat.current?.querySelectorAll<HTMLElement>("[data-reply-text]") ?? [])].at(-1)?.dataset.replyText;
      if (!text) return false;
      navigator.clipboard.writeText(text).then(() => setNotice("Copied last reply"), () => setNotice("Couldn’t copy"));
    }),
  }, id, event));
  useEffect(() => listenForShortcuts(handleShortcut), []);
  const path = `${botPath(bot.id)}/runs`;
  const newest = runs?.at(-1);
  function attach(list: FileList) {
    if (pending || !list.length) return;
    const next = Array.from(list);
    if (files.length + next.length > limits.count) return setError("Attach up to 10 images per message.");
    if (next.some(file => !limits.types.includes(file.type))) return setError("Choose JPEG, PNG or WebP images.");
    if (next.some(file => file.size > limits.bytes)) return setError("Each image must be 5 MB or smaller.");
    setError(undefined);
    setFiles([...files, ...next]);
  }
  async function send() {
    if (dictating || pending || (!prompt.trim() && !files.length)) return;
    void trigger("light");
    const text = prompt.trim();
    promptRef.current?.blur();
    setSendingAt(new Date().toISOString());
    setError(undefined);
    try {
      const replyTo = reply && { runId: reply.runId, eventId: reply.eventId };
      const form = new FormData();
      if (replyTo) form.append("replyTo", JSON.stringify(replyTo));
      form.append("prompt", text);
      for (const file of files) form.append("images", file);
      // Start uploading immediately, but let the outgoing bubble settle before showing activity.
      const [run] = await Promise.all([
        api.json<Run>(path, files.length ? {method:"POST", body:form} : post({prompt:text, replyTo})),
        new Promise(resolve => setTimeout(resolve, 180)),
      ]);
      setReply(current => current === reply ? undefined : current);
      setFiles([]);
      history.addRun(run);
      setPrompt("");
    } catch (cause) { setError(message(cause)); }
    finally { setSendingAt(undefined); }
  }
  return <>
  <section ref={chat} onDragOver={event => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
    onDrop={event => {
      if (event.dataTransfer.files.length) { event.preventDefault(); attach(event.dataTransfer.files); }
    }} aria-label={`Chat with ${bot.name}`} className={`relative flex min-w-0 flex-1 flex-col ${showDetails ? "max-md:invisible" : ""}`}>
    <ChatActions name={bot.name} chat={chat} history={history} onRename={onRename}>{header}</ChatActions>
    <Conversation className="min-h-0">
      {runs === undefined && !pending ? (
        !error && !history.error && <p className="chat-loading pt-20 text-center text-sm text-muted-foreground">Loading conversation…</p>
      ) : runs?.length === 0 && !pending ? <ConversationEmptyState className="overflow-y-auto px-5 pt-20">
        <div className="my-auto w-full max-w-lg">
          <BotPortrait><BotAvatar avatar={bot.avatar ?? defaultAvatar} size={104} /></BotPortrait>
          <h2 className="greeting pt-3">Say hello to {bot.name}</h2>
          <p className="mx-auto mt-3 max-w-sm text-pretty text-[15px] text-muted-foreground">Ask a question or schedule a task. Your bot can keep working after you close this tab.</p>
        </div>
      </ConversationEmptyState> :
        <ConversationContent
          firstId={runs?.[0]?.id} lastId={newest?.id} sending={pending}
          initialScrollTop={history.data?.scrollTop} onLeave={history.rememberPosition}
          onNearTop={history.data?.before && !history.olderError ? history.loadOlder : undefined}
          scrollClassName="overflow-auto [overflow-anchor:none] scroll-pt-20 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" className="mx-auto w-full max-w-4xl gap-6 px-4 pt-20 pb-5" style={{ "--chat-avatar-color": (bot.avatar ?? defaultAvatar).color } as CSSProperties}>
          {runs?.map((run, index) => <RunCard key={run.id} api={api} bot={bot} run={run} onImage={setPreview}
            onScreen={setScreenOpen} onReply={selectReply} previousAt={runs[index - 1]?.createdAt ?? history.data?.previousCreatedAt} />)}
          {sendingAt && <div className="flex flex-col gap-4">
            {startsGroup(sendingAt, newest?.createdAt) && <time dateTime={sendingAt} className="self-center text-xs text-muted-foreground">{messageTime(sendingAt)}</time>}
            <Message from="user" aria-label="Sending message" className="motion-safe:animate-[send-message_150ms_ease-out]">
              <MessageContent className="whitespace-pre-wrap">
                {reply && <ReplyPreview quote={reply} botName={bot.name} />}
                {!!files.length && <div className="flex flex-wrap justify-end gap-2">
                  {files.map((file, index) => <ImagePreview key={index} file={file} sent />)}
                </div>}
                {prompt.trim() && <span>{prompt.trim()}</span>}
              </MessageContent>
            </Message>
          </div>}
        </ConversationContent>}
      {history.loadingOlder && <span role="status" className="chat-loading pointer-events-none absolute inset-x-0 top-16 mx-auto w-fit rounded-full bg-card px-3 py-1 text-xs shadow-sm">Loading earlier messages…</span>}
      {history.olderError && <Button className="absolute left-1/2 top-16 -translate-x-1/2" variant="outline" onClick={history.loadOlder}>Retry loading earlier messages</Button>}
      <ConversationScrollButton aria-label="Scroll to latest message" />
    </Conversation>
    <div className="mobile-dock mx-auto w-full max-w-4xl shrink-0 px-4 pt-2 pb-6">
      {notice && <p role="status" className="mb-2 text-center text-sm text-muted-foreground">{notice}</p>}
      {(error || history.error) && <p role="alert" className="mb-2 text-sm text-destructive">{error || history.error?.message}</p>}
      {!pending && reply && <div role="region" aria-label="Replying to" className="mx-2 mb-2 flex items-center justify-between gap-2 rounded-xl bg-muted px-3 py-2">
        <ReplyPreview quote={reply} botName={bot.name} />
        <Button type="button" size="icon" variant="ghost" aria-label="Cancel reply" onClick={() => selectReply()}><X /></Button>
      </div>}
      <form onSubmit={event => event.preventDefault()} data-unsent={!!(prompt || files.length || reply || dictating || pending)}
        className="composer flex flex-wrap items-end gap-0 border bg-card p-[3px] md:gap-1 md:p-1.5">
        {!pending && files.length > 0 && <div className="flex w-full gap-2 overflow-x-auto p-1">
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
        {!dictating && <Button type="button" variant="ghost" size="icon-lg" className="size-11 rounded-full border-4 bg-muted" aria-label="Attach images"
          title={`Attach up to 10 images, 5 MB each (${formatCombo(comboFor("attach"), apple)})`} aria-keyshortcuts={ariaKeys(comboFor("attach"))} disabled={pending || files.length >= limits.count} onClick={() => {
            void trigger("selection");
            picker.current?.click();
          }}><PenIcon name="plus" className="size-5" /></Button>}
        <Textarea rows={1} spellCheck={spelling} ref={promptRef} readOnly={pending || dictating} onPaste={event => {
          if (event.clipboardData.files.length) { event.preventDefault(); attach(event.clipboardData.files); }
        }} aria-label="Message" aria-keyshortcuts="Shift+Escape" maxLength={20000} placeholder={`Ask ${bot.name}…`} enterKeyHint="enter" value={pending ? "" : prompt} onChange={(event) => setPrompt(event.target.value)} className={`max-h-48 min-h-11 min-w-0 resize-none px-1 md:px-1.5 py-2.5 leading-6 md:text-base border-none bg-transparent shadow-none focus-visible:ring-0 dark:bg-transparent ${dictating ? (prompt ? "w-full" : "hidden") : "flex-1"}`} onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape" && reply) selectReply();
          // Touch keyboards always keep bare Enter for new lines.
          const mod = event.metaKey || event.ctrlKey;
          if (event.key === "Enter" && !event.shiftKey && !event.altKey && (mod || (!required && !window.matchMedia("(pointer: coarse) and (hover: none)").matches))) {
            event.preventDefault();
            void send();
          }
        }} />
        {dictating ? <Dictation api={api} botId={bot.id} onFinish={finishDictation} /> :
          <Button type="button" variant="ghost" size="icon-lg" className="size-11 rounded-full border-4 bg-muted" disabled={pending}
            aria-label="Start dictation" title="Dictate up to 30 seconds" onClick={() => {
              const input = promptRef.current!;
              selection.current = [input.selectionStart, input.selectionEnd];
              setError(undefined);
              setDictating(true);
            }}><PenIcon name="mic" className="size-5" /></Button>}
        <Button aria-label="Send message" title={required ? `Send (${formatCombo({key:"Enter", mod:true}, apple)})` : "Send (Enter)"} aria-keyshortcuts={required ? "Meta+Enter Control+Enter" : "Enter Meta+Enter Control+Enter"} type="button" onClick={send} size="icon-lg" className="size-11 rounded-full border-4" disabled={dictating || pending || (!prompt.trim() && !files.length)}>{pending ? <LoaderCircle className="animate-spin" /> : <PenIcon name="send" className="size-5" />}</Button>
      </form>
    </div>
  </section>
  {preview && <Dialog open onOpenChange={open => { if (!open) setPreview(undefined); }}>
    <DialogContent className="sm:max-w-3xl">
      <DialogTitle>Attached image</DialogTitle>
      <PrivateImage api={api} path={preview} label="Attached image" className="mx-auto max-h-[75svh] object-contain" />
    </DialogContent>
  </Dialog>}
  {showDetails && <SchedulesPanel api={api} bot={bot} onClose={onCloseDetails}>
    <div className="px-4 py-4">
      <h2 className="mb-3 font-semibold">Screen</h2>
      <Button className="h-12 w-full justify-start gap-2.5 rounded-2xl px-3" variant="outline" onClick={() => setScreenOpen(true)}><PenIcon name="screen" className="size-6" /> See bot’s screen</Button>
    </div>
  </SchedulesPanel>}
  {screenOpen && <ScreenDialog initial={screenOpen === true ? undefined : screenOpen} api={api} bot={bot} runs={runs ?? []} fixture={fixture} onClose={() => setScreenOpen(false)} />}
  </>;
}

function ScreenDialog({ initial, api, bot, runs, fixture, onClose }: { initial?: BotScreen; api: ApiClient; bot: Bot; runs: Run[]; fixture: boolean; onClose: () => void }) {
  const run = initial?.session ? runs.find(item => item.id === initial.session?.runId) : runs.at(-1);
  const [screen, setScreen] = useState<BotScreen | undefined>(initial);
  const [error, setError] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    if (initial) return;
    api.json<BotScreen>(`${botPath(bot.id)}/screen`, { signal: controller.signal })
      .then(setScreen)
      .catch(cause => { if (!controller.signal.aborted) setError(message(cause)); });
    return () => controller.abort();
  }, [api, bot.id, initial]);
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
  return <div role="status" data-testid="turn-activity" data-activity-state={state} data-look={`${look.x.toFixed(2)},${look.y.toFixed(2)}`} className="turn-status-line flex flex-wrap items-center gap-2.5 text-sm text-muted-foreground">
    <BotAvatar avatar={bot.avatar ?? defaultAvatar} size={40} state={state === "thinking" ? "idle" : state} followPointer={false} lookAt={look} />
    <span>{label}</span>{children}
  </div>;
}

const RunCard = memo(function RunCard({ api, bot, run, onImage, onScreen, onReply, previousAt }: {
  api: ApiClient; bot: Bot; run: ChatRun; onImage: (path: string) => void;
  onScreen: (screen: BotScreen) => void; onReply: (quote: ReplyQuote) => void; previousAt?: string;
}) {
  const { events, connection, failure } = useRunEvents(api, run);
  const [actionError, setActionError] = useState<string>();
  const [stopping, setStopping] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, Approval>>();
  const parts = messageParts(events);
  const answers = new Map<string, QuestionAnswer>();
  for (const event of events) {
    if (event.type === "answer") answers.set(event.questionId, event.answer);
  }
  const status = events.findLast((event) => event.type === "status");
  const currentStatus = status?.type === "status" ? status.status : run.status;
  const browser = events.findLast(event => event.type === "browser");
  const takeover = browser?.type === "browser" && browser.session.status === "taken-over";
  const approvals = new Map<string, Approval>();
  for (const event of events) if (event.type === "approval") approvals.set(event.approval.id, event.approval);
  for (const approval of Object.values(overrides ?? {})) if (approvals.get(approval.id)?.status === "pending") approvals.set(approval.id, approval);
  const errors = events.flatMap((event) => event.type === "error" ? [event.message] : []);
  const terminal = terminalStatuses.has(currentStatus);
  const consultations = new Map<BotConsultation["id"], BotConsultation>();
  for (const event of events) if (event.type === "consultation") consultations.set(event.consultation.id, event.consultation);
  const specialists = [...consultations.values()];
  const formatBots = (items: BotConsultation[]) => new Intl.ListFormat().format([...new Set(items.map(item => item.botName))]);
  const sources = specialists.filter(item => item.status === "completed");
  const pendingSpecialists = specialists.filter(item => item.status === "queued" || item.status === "running");
  const attribution = specialists.length > 0 && <p className="-mb-2 text-xs text-muted-foreground" data-testid="bot-attribution" aria-live="polite">
    {sources.length ? `With input from ${formatBots(sources)}` : terminal || !pendingSpecialists.length ? `Asked ${formatBots(specialists)}` : `Asking ${formatBots(pendingSpecialists)}…`}
  </p>;
  const lastReply = parts.findLastIndex(part => "text" in part);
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
    {startsGroup(run.createdAt, previousAt) && <time dateTime={run.createdAt} className="self-center text-xs text-muted-foreground">{messageTime(run.createdAt)}</time>}
    {!run.scheduled && <Fragment>
      {run.handoff && <p className="-mb-2 self-start text-xs text-muted-foreground" data-testid="handoff-sender">From {run.handoff.sourceBotName}</p>}
      <ChatMessage sender={run.handoff?.sourceBotName ?? "You"} at={run.createdAt}
        quote={{runId:run.id, text:run.prompt, sender:run.handoff?.sourceBotName}} onReply={onReply}>
        {run.replyTo && <ReplyPreview quote={run.replyTo} botName={bot.name} />}
        {run.imageIds && <div className="flex flex-wrap justify-end gap-2">
          {run.imageIds.map((id,index) => {
            const path = `${botPath(bot.id)}/images/${id}`;
            return <button key={id} type="button" className="size-24 overflow-hidden" aria-label={`Open image ${index+1}`} onClick={() => onImage(path)}>
              <PrivateImage api={api} path={path} label={`Attachment ${index+1}`} className="size-24 rounded-lg object-cover" />
            </button>;
          })}
        </div>}
        {run.prompt && <span>{run.prompt}</span>}
      </ChatMessage>
    </Fragment>}
    {parts.map((part, index) => "text" in part ? <Fragment key={part.eventId}>
      {index === lastReply && attribution}
      <ChatMessage sender={bot.name} at={part.at ?? run.createdAt} quote={{runId:run.id, eventId:part.eventId, text:part.text}} onReply={onReply}>
        <MessageResponse streaming={!terminal && index === parts.length - 1}>{part.text}</MessageResponse>
      </ChatMessage>
    </Fragment> : part.apps ? <AppQuestion api={api} key={part.id} item={part} answer={answers.get(part.id)}
      active={currentStatus === "waiting" && !stopping}
      submit={answer => api.json(`${runPath(bot.id, run.id)}/questions/${encodeURIComponent(part.id)}`, post(answer))} /> : <QuestionCard key={`question-${part.id}`} item={part} answer={answers.get(part.id)}
      active={currentStatus === "waiting" && !stopping}
      submit={answer => api.json(`${runPath(bot.id, run.id)}/questions/${encodeURIComponent(part.id)}`, post(answer))} />)}
    {lastReply === -1 && attribution}
    {browser?.type === "browser" && <div className="flex flex-wrap items-center gap-2 text-sm">
      <Button variant="outline" size="sm" onClick={() => onScreen({
        session: browser.session,
        artifacts: events.flatMap(event => event.type === "artifact" ? [event.artifact] : []),
      })}>
        <PenIcon name="screen" className="size-5" />{takeover ? "Continue in browser" : terminal ? "View browser activity" : "Watch browser"}
      </Button>
      {takeover && !terminal && <span>Complete the step there, then select Hand back within five minutes. Never send passwords in chat.</span>}
    </div>}
    {Array.from(approvals.values()).map((approval) => <ApprovalCard key={approval.id} approval={approval} decide={(approved) => decide(approval, approved)} />)}
    {terminal && currentStatus !== "completed" && <p className="text-xs capitalize text-muted-foreground">{currentStatus}</p>}
    {connection === "reconnecting" && <p className="text-xs text-muted-foreground">Reconnecting…</p>}
    {connection === "connecting" && terminal && !parts.length && <p className="chat-loading text-xs text-muted-foreground">Loading reply…</p>}
    {(errors.length > 0 || failure || actionError) && <div role="alert" className="text-sm text-destructive">{[...errors, failure, actionError].filter(Boolean).join(" ")}</div>}
    {!terminal && <ThinkingIndicator bot={bot}
      state={currentStatus === "waiting" ? "waiting" : currentStatus === "consulting" || parts.length ? "working" : "thinking"}
      label={takeover ? "Waiting for you to hand back the browser" : currentStatus === "waiting" ? "Waiting for your response" : currentStatus === "consulting" ? "Waiting for other bots…" : currentStatus === "queued" ? "Getting ready…" : parts.length ? "Working…" : "Thinking…"}>
      <Button variant="ghost" size="xs" onClick={() => void stop()} disabled={stopping} aria-label="Cancel run"><Square /> Stop</Button>
    </ThinkingIndicator>}
  </article>;
});
