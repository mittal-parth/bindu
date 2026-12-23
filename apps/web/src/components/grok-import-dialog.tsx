"use client";
/** Move from Grok Bot: the user sends each Grok Bot a prompt, pastes the replies here, reviews what will be created, then imports. */
import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { grokExportPrompt, type GrokImportPreview, type GrokImportResult } from "@bindu/contracts/grok";
import { type ApiClient, message, post } from "@/lib/api";
import { PenUnderline } from "./bindu-art";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Textarea } from "./ui/textarea";

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const checkbox = "mt-0.5 size-4 shrink-0 accent-(--print)";

export function GrokImportDialog({api, onImported, onClose}: {api: ApiClient; onImported(): void; onClose(): void}) {
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<GrokImportPreview>();
  const [bots, setBots] = useState<boolean[]>([]);
  const [memory, setMemory] = useState<boolean[]>([]);
  const [result, setResult] = useState<GrokImportResult>();
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try { await task(); } catch (cause) { setError(message(cause)); } finally { setBusy(false); }
  }
  const review = () => run(async () => {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const next = await api.json<GrokImportPreview>("/import/grok/preview", post({text, timezone}));
    setPreview(next);
    setBots(next.bots.map(bot => !bot.duplicate));
    setMemory(next.memory.map(() => true));
  });
  const confirm = () => run(async () => {
    const chosen = preview!.bots.filter((_, i) => bots[i]).map(({name, instructions, schedules}) => ({name, instructions, schedules}));
    setResult(await api.json<GrokImportResult>("/import/grok", post({bots: chosen, memory: preview!.memory.filter((_, i) => memory[i])})));
    onImported();
  });
  async function copy() {
    await navigator.clipboard.writeText(grokExportPrompt);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  const selected = bots.filter(Boolean).length + memory.filter(Boolean).length;
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto rounded-3xl sm:max-w-lg sm:p-6">
      <DialogHeader className="text-left">
        <DialogTitle className="mb-1 text-lg">Import from <PenUnderline>Grok</PenUnderline></DialogTitle>
        <DialogDescription>Bring your Grok Bots over as Bindu bots, with their schedules and what they know about you.</DialogDescription>
      </DialogHeader>

      {result ? <div className="space-y-4 text-sm" role="status">
        <p>Imported {plural(result.bots, "bot")}, {plural(result.schedules, "paused schedule")} and {plural(result.memory, "memory")}.</p>
        {result.schedules > 0 && <p className="text-muted-foreground">Schedules start paused. Resume each one from its bot’s schedule panel when you’re ready.</p>}
        {result.notes.map(note => <p key={note} className="text-muted-foreground">{note}</p>)}
        <div className="flex justify-end"><Button onClick={onClose}>Done</Button></div>
      </div>

      : preview ? <div className="min-w-0 space-y-5 text-sm">
        <section className="space-y-2">
          <h3 className="font-medium">Bots</h3>
          <ul className="space-y-2">
            {preview.bots.map((bot, i) => <li key={bot.name} className="rounded-xl bg-muted/60 p-3">
              <label className="flex items-start gap-3">
                <input type="checkbox" className={checkbox} checked={bots[i]} disabled={busy}
                  onChange={event => setBots(list => list.map((value, j) => j === i ? event.target.checked : value))} />
                <span className="min-w-0 space-y-1">
                  <span className="block font-medium">{bot.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {bot.duplicate ? "Already in Bindu. " : ""}
                    {bot.schedules.length ? plural(bot.schedules.length, "schedule") + ", paused" : "No schedules"}
                    {bot.instructions ? "" : " · No instructions"}
                  </span>
                </span>
              </label>
              {bot.notes.length > 0 && <ul className="mt-2 ml-7 list-disc space-y-1 pl-4 text-xs text-muted-foreground">
                {bot.notes.map(note => <li key={note}>{note}</li>)}
              </ul>}
            </li>)}
          </ul>
        </section>
        {preview.memory.length > 0 && <section className="space-y-2">
          <h3 className="font-medium">Add to memory</h3>
          <p className="text-xs text-muted-foreground">All your bots will know these.</p>
          <ul className="space-y-1.5">
            {preview.memory.map((line, i) => <li key={line}>
              <label className="flex items-start gap-3">
                <input type="checkbox" className={checkbox} checked={memory[i]} disabled={busy}
                  onChange={event => setMemory(list => list.map((value, j) => j === i ? event.target.checked : value))} />
                <span>{line}</span>
              </label>
            </li>)}
          </ul>
        </section>}
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" disabled={busy} onClick={() => setPreview(undefined)}>Back</Button>
          <Button disabled={busy || !selected} onClick={() => void confirm()}>{busy ? "Importing…" : "Import"}</Button>
        </div>
      </div>

      : <div className="min-w-0 space-y-4 text-sm">
        <ol className="list-decimal space-y-2 pl-5">
          <li>Copy this message and send it to a Grok Bot. It replies with its setup.</li>
          <li>Paste the reply below. For several bots, send the message to each one and paste all the replies together.</li>
        </ol>
        <Button variant="outline" className="w-full rounded-full" onClick={() => void copy()}>
          {copied ? <><Check /> Copied</> : <><Copy /> Copy message for Grok</>}
        </Button>
        <label htmlFor="grok-replies" className="sr-only">Grok replies</label>
        <Textarea id="grok-replies" value={text} rows={8} disabled={busy} className="max-h-72 font-mono text-xs"
          placeholder="Paste the Grok Bot’s reply here" onChange={event => setText(event.target.value)} />
        <p className="text-xs text-muted-foreground">Nothing is created until you review and choose Import. Passwords and keys are never imported.</p>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <div className="flex justify-end">
          <Button disabled={busy || !text.trim()} onClick={() => void review()}>{busy ? "Reading…" : "Review"}</Button>
        </div>
      </div>}
    </DialogContent>
  </Dialog>;
}
