"use client";
/** Bring a whole roster over in one paste and report the outcome by category. */
import { useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { assistantExportPrompt, type AssistantImportResult } from "@bindu/contracts/grok";
import { type ApiClient, message, post } from "@/lib/api";
import { PenIcon, PenUnderline } from "./bindu-art";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Switch } from "./ui/switch";
import { Textarea } from "./ui/textarea";

function Outcome({result, includeMemory}: {result: AssistantImportResult; includeMemory: boolean}) {
  const categories = [
    {key: "bots", label: "Bots", icon: "bots"},
    {key: "schedules", label: "Schedules", icon: "clock"},
    {key: "memory", label: "Shared memories", icon: "memory"},
  ] as const;
  return <div role="status" className="space-y-4">
    <p className="font-medium">{result.bots + result.memory + result.schedules ? "Import complete" : "Nothing new to import"}</p>
    <dl className="divide-y rounded-2xl border bg-muted/45 px-4">
      {categories.map(({key, label, icon}) => {
        const skipped = result.skipped[key];
        const count = result[key];
        return <div key={key} className="flex min-h-14 items-center justify-between gap-3 py-2">
          <dt className="flex items-center gap-2"><PenIcon name={icon} className="size-4 shrink-0" />{label}</dt>
          <dd className="text-right text-sm text-muted-foreground tabular-nums">
            {key === "memory" && !includeMemory ? "Off" : <>
              {count ? <strong className="font-medium text-foreground">{count} imported</strong> : !skipped && "None added"}
              {key === "schedules" && !!result.paused && <span> · {result.paused} paused</span>}
              {!!skipped && <span>{count ? " · " : ""}{skipped} skipped</span>}
            </>}
          </dd>
        </div>;
      })}
    </dl>
    {result.notes.map(note => <p key={note} className="text-sm text-muted-foreground">{note}</p>)}
  </div>;
}

const step = "inline-grid size-5 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold";

export function AssistantImportDialog({api, onImported, onClose}: {api: ApiClient; onImported(): void; onClose(): void}) {
  const title = useRef<HTMLHeadingElement>(null);
  const [text, setText] = useState("");
  const [includeMemory, setIncludeMemory] = useState(true);
  const [result, setResult] = useState<AssistantImportResult>();
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function submit() {
    setBusy(true);
    setError(undefined);
    try {
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      setResult(await api.json<AssistantImportResult>("/import/assistant", post({text, timezone, includeMemory})));
      onImported();
    } catch (cause) {
      setError(message(cause));
    } finally { setBusy(false); }
  }

  async function copy() {
    setError(undefined);
    try {
      await navigator.clipboard.writeText(assistantExportPrompt);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { setError("Couldn’t copy automatically. Select the prompt and copy it manually."); }
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent onOpenAutoFocus={event => { event.preventDefault(); title.current?.focus(); }} showCloseButton={!busy} className="max-h-[92dvh] grid-cols-1 gap-5 overflow-y-auto rounded-3xl bg-background p-5 sm:max-w-xl sm:p-6 [@media(max-height:700px)]:gap-3 [@media(max-height:700px)]:p-4">
      <DialogHeader className="text-left">
        <DialogTitle ref={title} tabIndex={-1} className="mb-1 pr-6 text-lg leading-tight font-semibold tracking-tight outline-none sm:text-xl">Import from another <PenUnderline>assistant</PenUnderline></DialogTitle>
        <DialogDescription className={result ? "sr-only" : "[@media(max-height:700px)]:sr-only"}>Bring over bots, schedules and memories.</DialogDescription>
      </DialogHeader>
      {result ? <>
        <Outcome result={result} includeMemory={includeMemory} />
        <Button className="h-11 justify-self-end rounded-full px-6" onClick={onClose}>Done</Button>
      </> : <>
        <div className="space-y-2">
          <label htmlFor="assistant-prompt" className="flex items-center gap-2 font-medium"><span className={step}>1</span>Send this to your assistant</label>
          <div className="relative">
            <Textarea id="assistant-prompt" readOnly value={assistantExportPrompt}
              className="h-28 resize-none [@media(max-height:700px)]:h-20 rounded-2xl border-border bg-muted/60 p-3 pr-24 text-sm text-muted-foreground [field-sizing:fixed] [scrollbar-width:thin]" />
            <Button variant="outline" className="absolute top-2 right-3 rounded-full" onClick={copy} disabled={busy}>
              {copied ? <><Check /> Copied</> : <><Copy /> Copy</>}
            </Button>
          </div>
        </div>
        <div className="space-y-2">
          <label htmlFor="assistant-reply" className="flex items-center gap-2 font-medium"><span className={step}>2</span>Paste the reply here</label>
          <Textarea id="assistant-reply" spellCheck={false} value={text} disabled={busy} className="h-32 resize-none [@media(max-height:700px)]:h-20 rounded-2xl p-3 [field-sizing:fixed]"
            placeholder="Paste the full reply…" onChange={event => { setText(event.target.value); setError(undefined); }} />
        </div>
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="assistant-memory" className="font-medium">Import memory
            <span className="mt-1 block text-xs font-normal text-muted-foreground">Include bot notes and shared facts about you.</span>
          </label>
          <Switch id="assistant-memory" checked={includeMemory} disabled={busy} onCheckedChange={setIncludeMemory}
            className="data-[state=checked]:bg-(--print) data-[state=unchecked]:bg-muted-foreground/80" />
        </div>
        <p className="text-[13px] text-muted-foreground">Schedules start unless paused. Turn off matching schedules in your other assistant to avoid duplicate runs.</p>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" className="h-11 rounded-full px-4" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button className="h-11 rounded-full px-6" disabled={busy || !text.trim()} onClick={submit}>{busy ? "Importing…" : "Import"}</Button>
        </div>
      </>}
    </DialogContent>
  </Dialog>;
}
