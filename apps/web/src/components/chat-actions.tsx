"use client";

/** Actions for the current conversation, independent of the message composer. */
import { useEffect, useEffectEvent, useRef, useState, type ReactNode, type RefObject } from "react";
import { ChevronDown, ChevronUp, Ellipsis, Pencil, X } from "lucide-react";
import { message } from "@/lib/api";
import { listenForShortcuts, modalOpen, type ShortcutId } from "@/lib/shortcuts";
import type { useChatHistory } from "@/lib/use-chat-history";
import { PenIcon, PenUnderline } from "./bindu-art";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { Input } from "./ui/input";

type Rename = (name: string) => Promise<void>;
type Transcript = { chat: RefObject<HTMLElement | null>; history: ReturnType<typeof useChatHistory> };

export function ChatActions({name, onRename, children, ...transcript}: Transcript & {
  name: string; onRename: Rename; children: ReactNode;
}) {
  const [action, setAction] = useState<"rename" | "find">();
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const shortcut = useEffectEvent((id: ShortcutId) => {
    const chat = transcript.chat.current;
    if (id !== "find" || modalOpen() || !chat || getComputedStyle(chat).visibility !== "visible") return false;
    setAction("find");
    search.current?.select();
    return true;
  });
  useEffect(() => listenForShortcuts(shortcut), []);

  function close() {
    setAction(undefined);
    requestAnimationFrame(() => trigger.current?.focus({preventScroll:true}));
  }

  if (action === "find") return <FindInChat {...transcript} input={search} onClose={close} />;
  return <>
    {children}
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button ref={trigger} variant="ghost" size="icon-lg" aria-label="Chat options"
          className="absolute top-3 right-3 z-10 size-11 rounded-full border-border bg-card shadow-sm md:hidden">
          <Ellipsis className="size-5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={8} className="w-48 rounded-2xl p-1.5 shadow-lg"
        onCloseAutoFocus={event => { if (action) event.preventDefault(); }}>
        <DropdownMenuItem className="h-11 gap-3 rounded-xl px-3" onSelect={() => setAction("rename")}>
          <Pencil /> Rename bot
        </DropdownMenuItem>
        <DropdownMenuItem className="h-11 gap-3 rounded-xl px-3" onSelect={() => setAction("find")}>
          <PenIcon name="search" /> Find in chat
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    {action === "rename" && <RenameBot name={name} onRename={onRename} onClose={close} />}
  </>;
}

function RenameBot({name, onRename, onClose}: {name: string; onRename: Rename; onClose(): void}) {
  const [draft, setDraft] = useState(name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const disabled = saving || !draft.trim() || name === draft.trim();

  return <Dialog open onOpenChange={open => { if (!open && !saving) onClose(); }}>
    <DialogContent showCloseButton={!saving} className="rounded-3xl p-5 sm:max-w-sm">
      <DialogHeader>
        <DialogTitle className="text-lg font-semibold">Rename <PenUnderline>bot</PenUnderline></DialogTitle>
        <DialogDescription className="sr-only">Choose a new name for {name}.</DialogDescription>
      </DialogHeader>
      <form className="grid gap-4" onSubmit={async event => {
        event.preventDefault();
        if (disabled) return;
        setSaving(true);
        try { await onRename(draft.trim()); onClose(); }
        catch (cause) { setError(message(cause)); setSaving(false); }
      }}>
        <Input className="h-11 rounded-xl" aria-label="Bot name" maxLength={120} required value={draft}
          disabled={saving} onChange={event => { setDraft(event.target.value); setError(""); }} />
        {error && <p className="text-destructive" role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" disabled={saving} className="h-11 rounded-full px-4" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={disabled} className="h-11 rounded-full px-5">{saving ? "Saving…" : "Rename"}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}

/** Search rendered text so Markdown punctuation and hidden controls are excluded.
 * Ranges can cross inline formatting without rewriting a streaming message.
 */
function matchesIn(log: Element, query: string) {
  const matches: Range[] = [];
  if (!query) return matches;
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
  for (const bubble of log.querySelectorAll(".is-user .chat-bubble > span, .is-assistant .chat-bubble")) {
    const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT);
    const nodes: {node: Node; start: number}[] = [];
    let content = "";
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement?.closest("button, [aria-hidden=true], .sr-only")) continue;
      nodes.push({node, start:content.length});
      content += node.textContent;
    }
    let cursor = 0;
    for (const match of content.matchAll(pattern)) {
      const end = match.index + match[0].length;
      while (nodes[cursor + 1]?.start <= match.index) cursor++;
      const range = document.createRange();
      range.setStart(nodes[cursor].node, match.index - nodes[cursor].start);
      while (nodes[cursor + 1]?.start < end) cursor++;
      range.setEnd(nodes[cursor].node, end - nodes[cursor].start);
      matches.push(range);
    }
  }
  // Start at the most recent result. Earlier pages append to this order.
  return matches.reverse();
}

function FindInChat({chat, history, input, onClose}: Transcript & {
  input: RefObject<HTMLInputElement | null>; onClose(): void;
}) {
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Range[]>([]);
  const [index, setIndex] = useState(0);
  const term = query.trim();
  const current = index < matches.length ? index : 0;
  const active = matches[current];
  const before = history.data?.before;
  const load = useEffectEvent(() => history.loadOlder());

  // Reuse the normal history cursor and stop requesting pages as soon as find closes.
  useEffect(() => {
    if (!term || !before || history.loadingOlder || history.olderError) return;
    const timer = setTimeout(() => load(), 150);
    return () => clearTimeout(timer);
  }, [term, before, history.loadingOlder, history.olderError]);

  useEffect(() => {
    const log = chat.current?.querySelector('[role="log"]');
    if (!log || !term) return;
    let frame = 0;
    function refresh() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const results = matchesIn(log!, term);
        setMatches(results);
        if (CSS.highlights) {
          const highlights = new Highlight();
          for (const match of results) highlights.add(match);
          CSS.highlights.set("chat-find", highlights);
        }
      });
    }
    const observer = new MutationObserver(refresh);
    observer.observe(log, {subtree:true, childList:true, characterData:true});
    refresh();
    return () => { cancelAnimationFrame(frame); observer.disconnect(); CSS.highlights?.delete("chat-find"); };
  }, [chat, term]);

  useEffect(() => {
    if (!active) return;
    const scroller = chat.current?.querySelector('[role="log"]')?.firstElementChild;
    if (!scroller) return;
    const rect = active.getBoundingClientRect();
    scroller.scrollTop += rect.top + rect.height / 2 - scroller.getBoundingClientRect().top - scroller.clientHeight / 2;
    const bubble = active.startContainer.parentElement?.closest(".chat-bubble");
    if (CSS.highlights) CSS.highlights.set("chat-current", new Highlight(active));
    else bubble?.setAttribute("data-find-current", "");
    return () => { CSS.highlights?.delete("chat-current"); bubble?.removeAttribute("data-find-current"); };
  }, [active, chat]);

  function move(step: number) {
    if (matches.length) setIndex((current + step + matches.length) % matches.length);
  }
  return <div role="search" className="absolute inset-x-2 top-3 z-10 mx-auto flex max-w-xl items-center rounded-full border bg-background px-1 shadow-md"
    onKeyDown={event => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Escape") { event.preventDefault(); onClose(); }
      if (event.key === "Enter" && event.target === input.current) { event.preventDefault(); move(event.shiftKey ? -1 : 1); }
    }}>
    <Input autoFocus ref={input} type="search" aria-label="Find in chat" placeholder="Find in chat" value={query}
      className="h-10 flex-1 rounded-full border-none bg-transparent shadow-none dark:bg-transparent"
      onChange={event => { if (event.target.value.trim() !== term) setMatches([]); setQuery(event.target.value); setIndex(0); }} />
    <span role="status" className="px-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
      {term && (matches.length ? `${current + 1}/${matches.length}` : before ? "…" : "No matches")}
    </span>
    <Button variant="ghost" size="icon-lg" className="h-11 rounded-full" aria-label="Previous match" disabled={!matches.length} onClick={() => move(1)}><ChevronUp /></Button>
    <Button variant="ghost" size="icon-lg" className="h-11 rounded-full" aria-label="Next match" disabled={!matches.length} onClick={() => move(-1)}><ChevronDown /></Button>
    <Button variant="ghost" size="icon-lg" className="h-11 rounded-full" aria-label="Close find" onClick={onClose}><X /></Button>
  </div>;
}
