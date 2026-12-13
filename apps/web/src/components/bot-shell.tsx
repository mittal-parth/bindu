"use client";
/** Bot navigation, settings and one chat per bot, adapted from Companion's shell. */
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Link, { type LinkProps } from "next/link";
import { usePathname } from "next/navigation";
import { CalendarClock, Menu, Search, Plus, Settings2, LogOut, ChartColumn } from "lucide-react";
import { createApi, botPath, post, patch, message } from "@/lib/api";
import type { Bot } from "@/lib/contracts";
import type { Account, ClientAuth } from "@/lib/supabase/gate";
import { signOut } from "@/app/auth/actions";
import { AvatarPicker, BotAvatar } from "./bot-avatar";
import { defaultAvatar, type BotAvatar as ChosenAvatar } from "@bindu/contracts/avatar";
import { useSwipeable } from "react-swipeable";
import { useWebHaptics } from "web-haptics/react";
import { ConnectionPanel } from "./connection-panel";
import { UsageDialog } from "./usage-dialog";
import { Chat } from "./chat";
import { ThemeToggle } from "./theme-toggle";
import { Button } from "./ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "./ui/dialog";
import { cn } from "@/lib/utils";

export function BotShell({ account, clientAuth }: { account: Account; clientAuth: ClientAuth }) {
  const api = useMemo(() => createApi(clientAuth), [clientAuth]);
  const [bots, setBots] = useState<Bot[]>();
  const [error, setError] = useState<string>();
  const [modal, setModal] = useState<"new" | "edit" | null>(null);
  const [usageOpen, setUsageOpen] = useState(false);
  const [schedules, setSchedules] = useState(false);
  const pathname = usePathname();
  const [sidebar, setSidebar] = useState(pathname === "/");
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const active = pathname === "/" ? bots?.[0] : bots?.find((bot) => botPath(bot.id) === pathname);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const searchButton = useRef<HTMLButtonElement>(null);
  const { trigger } = useWebHaptics();
  const filtered = bots?.filter((bot) => bot.name.toLowerCase().includes(query.trim().toLowerCase()));

  function showBots(open: boolean) {
    void trigger("selection");
    setSidebar(open);
    setQuery("");
    setSearchOpen(false);
    if (open) setSchedules(false);
  }
  const swipe = useSwipeable({
    delta: 60,
    swipeDuration: 700,
    onSwiped: ({ dir, absX, absY, event }) => {
      if (!window.matchMedia("(width < 48rem)").matches || absX < absY * 2) return;
      if (event.target instanceof Element && event.target.closest("input, textarea, pre, table, [role=dialog]")) return;
      if (dir === "Right" && !sidebar) showBots(true);
      if (dir === "Left" && sidebar && active) showBots(false);
    },
  });

  // Both routes share this authenticated shell. Next syncs usePathname with native
  // history, including Back and Forward, without replacing the bot list.
  function navigate(path: string) {
    showBots(path === "/");
    if (pathname !== path) window.history.pushState(null, "", path);
  }

  function shellLink(href: string): LinkProps {
    return {
      href,
      prefetch: false,
      onNavigate(event) {
        event.preventDefault();
        navigate(href);
      },
    };
  }

  useEffect(() => {
    let live = true;
    void api.json<Bot[]>("/bots").then(
      (rows) => { if (live) { setBots(rows); setError(undefined); } },
      (cause) => { if (live) setError(message(cause)); },
    );
    return () => { live = false; };
  }, [api]);

  async function save(name: string, instructions: string, avatar: ChosenAvatar) {
    if (modal === "edit" && active) {
      const updated = await api.json<Bot>(botPath(active.id), patch({ name, instructions, avatar }));
      setBots((previous) => previous?.map((bot) => bot.id === updated.id ? updated : bot));
    } else {
      const created = await api.json<Bot>("/bots", post({ name, instructions, avatar }));
      setBots((previous) => [...(previous ?? []), created]);
      navigate(botPath(created.id));
    }
    setModal(null);
  }

  const initial = account.label[0]?.toUpperCase();
  const profile = (mobile: boolean) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button aria-label="Profile" variant="ghost" className={mobile ? "size-11 rounded-full bg-secondary p-0 md:hidden" : "hidden min-w-0 flex-1 justify-start px-1 md:flex"}>
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full md:bg-muted">{initial}</span>
          {!mobile && <span className="truncate text-xs">{account.label}</span>}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuLabel className="break-all">
          {account.name && <div>{account.name}</div>}
          <div className="text-muted-foreground">{account.label}</div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="min-h-11" onSelect={() => setUsageOpen(true)}><ChartColumn /> Usage</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="min-h-11" onSelect={() => void signOut()}><LogOut /> Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const search = (
    <label className="relative min-w-0 flex-1">
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input type="search" aria-label="Search bots" placeholder="Search bots" value={query}
        autoFocus={searchOpen} className="h-11 rounded-full bg-background pl-9 md:h-10"
        onChange={(event) => {
          setQuery(event.target.value);
          setSearchOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          setQuery("");
          setSearchOpen(false);
          searchButton.current?.focus();
        }}
      />
    </label>
  );

  return <div {...swipe} className="bot-shell flex h-dvh overflow-hidden max-md:touch-pan-y max-md:touch-pinch-zoom">
    <nav aria-label="Bots" className={cn("max-md:fixed max-md:inset-0 max-md:z-30 max-md:motion-safe:animate-[show-bots_180ms_ease-out] flex w-full shrink-0 flex-col bg-sidebar text-sidebar-foreground md:w-64 md:border-r", !sidebar && "max-md:hidden")}>
      <div className="flex shrink-0 items-center justify-between gap-2 p-3">
        {profile(true)}
        <Link {...shellLink("/")} className="hidden items-center gap-2 text-sm font-semibold md:flex"><span className="flex size-6 items-center justify-center rounded-full bg-primary text-primary-foreground">b</span> Bindu</Link>
        <div className="flex gap-2">
          <Button ref={searchButton} aria-label="Search bots" aria-expanded={searchOpen} variant="outline" size="icon-lg" className="hidden rounded-full md:inline-flex"
            onClick={() => { setQuery(""); setSearchOpen(!searchOpen); }}>
            <Search className="size-5" />
          </Button>
          <Button aria-label="New bot" variant="outline" size="icon-lg" className="rounded-full max-md:size-11" onClick={() => setModal("new")}><Plus className="size-5" /></Button>
        </div>
      </div>
      {searchOpen && <div className="hidden px-3 pb-2 md:flex">{search}</div>}
      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-2">
        {filtered?.map((bot) => <Link key={bot.id} {...shellLink(botPath(bot.id))} aria-current={bot.id === active?.id ? "page" : undefined} className={cn("flex min-w-0 shrink-0 items-center gap-3 rounded-lg px-3 py-2.5 hover:bg-sidebar-accent", bot.id === active?.id && "bg-sidebar-accent")}>
          <BotAvatar avatar={bot.avatar ?? defaultAvatar} size={48} /><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{bot.name}</span><span className="block truncate text-xs text-muted-foreground">{previews[bot.id] || "Your assistant"}</span></span>
        </Link>)}
        {error && <p role="alert" className="p-3 text-sm text-destructive md:hidden">{error}</p>}
        {bots && bots.length > 0 && !filtered?.length && <p role="status" className="p-3 text-sm text-muted-foreground">No matching bots</p>}
        {bots?.length === 0 && <p className="p-3 text-sm text-muted-foreground">No chats yet</p>}
      </div>
      <div className="flex items-center gap-2 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:border-t">
        <div className="flex min-w-0 flex-1 md:hidden">{search}</div>
        {profile(false)}
        <ConnectionPanel api={api} fixture={clientAuth.mode === "fixture"} />
      </div>
    </nav>
    <section className={cn("flex min-w-0 flex-1 flex-col", sidebar && "max-md:invisible")}>
      <header className="relative flex h-14 shrink-0 items-center justify-between border-b gap-1 px-3">
        <div className="flex shrink-0 items-center"><Button variant="ghost" aria-label="Open navigation" size="icon-lg" className="size-11 md:hidden" onClick={() => showBots(true)}><Menu /></Button></div>
        {active ? <div className="flex min-w-0 items-center gap-1.5">
          <button aria-expanded={schedules} aria-label={`Schedules for ${active.name}`} className="flex min-w-0 items-center gap-2 rounded-full px-2 py-1 hover:bg-muted" onClick={() => setSchedules((open) => !open)}>
            <BotAvatar avatar={active.avatar ?? defaultAvatar} size={32} followPointer={false} /><h1 className="truncate text-sm font-semibold">{active.name}</h1><CalendarClock className="hidden size-3.5 text-muted-foreground sm:block" />
          </button>
          <Button aria-label="Bot settings" variant="ghost" size="icon-sm" onClick={() => setModal("edit")}><Settings2 /></Button>
        </div> : <h1 className="text-sm font-medium">Bindu</h1>}
        <ThemeToggle />
      </header>
      {error ? <p role="alert" className="px-5 py-3 text-sm text-destructive">{error}</p> : null}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {active ? <Chat key={active.id} api={api} bot={active} fixture={clientAuth.mode === "fixture"} showDetails={schedules} onCloseDetails={() => setSchedules(false)} onPreview={(preview) => setPreviews((previous) => ({ ...previous, [active.id]: preview }))} /> :
          <main className="flex flex-1 flex-col items-center justify-center gap-5 p-6 text-center">
            <BotAvatar avatar={defaultAvatar} size={100} />
            {bots === undefined ? <p className="text-sm text-muted-foreground">{error ? "Could not open Bindu." : "Loading your bots…"}</p> : pathname !== "/" ? <><h2 className="font-semibold">Bot not found</h2><Link {...shellLink("/")} className="text-sm underline">Return to your bots</Link></> :
              <div><h2 className="text-xl font-semibold">Create your first bot</h2><p className="mt-2 max-w-sm text-sm text-muted-foreground">Start a conversation, set a recurring task, or ask for help. Your bot keeps working when you leave.</p></div>
            }
          </main>}
      </div>
    </section>
    {usageOpen && <UsageDialog api={api} onClose={() => setUsageOpen(false)} />}
    {modal && <BotForm key={modal === "edit" ? active?.id : modal} existing={modal === "edit" ? active : undefined} onSave={save} onClose={() => setModal(null)} />}
  </div>;
}

function BotForm({ existing, onSave, onClose }: { existing?: Bot; onSave: (name: string, instructions: string, avatar: ChosenAvatar) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState(existing?.name ?? "");
  const [avatar, setAvatar] = useState(existing?.avatar ?? defaultAvatar);
  const [instructions, setInstructions] = useState(existing?.instructions ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true); setError(undefined);
    try { await onSave(name.trim(), instructions.trim(), avatar); }
    catch (cause) { setError(message(cause)); setBusy(false); }
  }
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
    <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg">
      <DialogHeader><DialogTitle>{existing ? "Bot settings" : "New bot"}</DialogTitle><DialogDescription>Choose an avatar, name and optional instructions.</DialogDescription></DialogHeader>
      <form className="grid gap-3" onSubmit={submit}>
        <AvatarPicker avatar={avatar} onChange={setAvatar} disabled={busy} previewSize={96} />
        <label htmlFor="bot-name" className="font-medium">Name</label><Input id="bot-name" value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} />
        <label htmlFor="bot-instructions" className="font-medium">Instructions <span className="text-muted-foreground font-normal">(optional)</span></label><Textarea id="bot-instructions" value={instructions} onChange={(event) => setInstructions(event.target.value)} maxLength={20000} placeholder="How should your bot help?" />
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <Button type="submit" disabled={busy || !name.trim()}>{busy ? "Saving…" : existing ? "Save settings" : "Create bot"}</Button>
      </form>
    </DialogContent>
  </Dialog>;
}
