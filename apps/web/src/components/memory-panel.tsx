"use client";
/** The user's shared memory: what every bot knows about them, with edit, clear and an off switch. */
import { useEffect, useState } from "react";
import type { MemorySnapshot } from "@bindu/contracts";
import { type ApiClient, message } from "@/lib/api";
import { Button } from "./ui/button";
import { Switch } from "./ui/switch";
import { Textarea } from "./ui/textarea";

const put = (text: string, version: number): RequestInit => ({ method: "PUT", body: JSON.stringify({ text, version }) });

export function MemoryPanel({api, busy, setBusy}: {api: ApiClient; busy: boolean; setBusy(busy: boolean): void}) {
  const [memory, setMemory] = useState<MemorySnapshot>();
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const snapshot = await api.json<MemorySnapshot>("/memory", {signal: controller.signal});
        setMemory(snapshot);
        setDraft(snapshot.text);
        setError(undefined);
      } catch (cause) {
        if (!controller.signal.aborted) setError(message(cause));
      }
    }
    void load();
    return () => controller.abort();
  }, [api, reloads]);

  async function change(request: () => Promise<MemorySnapshot>) {
    setBusy(true);
    setSaved(false);
    try {
      const snapshot = await request();
      setMemory(snapshot);
      setDraft(snapshot.text);
      setError(undefined);
      setSaved(true);
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }

  if (!memory) return error ? <p role="alert" className="text-sm text-destructive">{error}</p> : <p role="status">Loading memory…</p>;
  const edited = draft.trim() !== memory.text;
  return <div className="space-y-4 text-sm">
    <section className="flex items-start justify-between gap-4 rounded-xl bg-muted/60 p-4">
      <div className="space-y-1">
        <label htmlFor="memory-enabled" className="font-medium">Memory</label>
        <p className="text-xs text-muted-foreground">
          All your bots can read this. Bindu notes lasting facts from your chats, and bots save anything you ask them to remember.
        </p>
      </div>
      <Switch id="memory-enabled" checked={memory.enabled} disabled={busy}
        onCheckedChange={enabled => change(() => api.json<MemorySnapshot>("/memory", {method: "PATCH", body: JSON.stringify({enabled})}))} />
    </section>
    <section className="space-y-2 px-1">
      <label htmlFor="memory-text" className="font-medium">Saved memories</label>
      <Textarea id="memory-text" value={draft} disabled={busy || !memory.enabled} rows={8}
        placeholder={memory.enabled ? "Nothing saved yet. Try telling a bot “Remember that I’m vegetarian.”" : "Memory is off."}
        className="max-h-72 font-mono text-xs" onChange={event => { setDraft(event.target.value); setSaved(false); }} />
      <p className="text-xs text-muted-foreground">One fact per line. Lines marked auto were noted automatically.</p>
      {error && <div role="alert" className="flex items-center justify-between gap-2 text-destructive">
        <span>{error}</span>
        <Button size="sm" variant="ghost" onClick={() => setReloads(count => count + 1)}>Reload</Button>
      </div>}
      {saved && !edited && <p role="status" className="text-xs text-muted-foreground">Memory saved.</p>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" disabled={busy || !memory.text} onClick={() => {
          if (confirm("Clear everything your bots remember about you?")) void change(() => api.json<MemorySnapshot>("/memory", put("", memory.version)));
        }}>Clear all</Button>
        <Button disabled={busy || !edited} onClick={() => void change(() => api.json<MemorySnapshot>("/memory", put(draft, memory.version)))}>Save</Button>
      </div>
    </section>
  </div>;
}
