"use client";
/** Bot navigation, settings and one chat per bot, adapted from Companion's shell. */
import { useEffect, useEffectEvent, useMemo, useRef, useState, type FormEvent } from "react";
import Link, { type LinkProps } from "next/link";
import { usePathname } from "next/navigation";
import { Menu, Pencil } from "lucide-react";
import { createApi, botPath, post, patch, message } from "@/lib/api";
import { botConsultationDescriptionMaxLength, type Bot, type BotListItem, type BotSettings } from "@bindu/contracts";
import type { Account, ClientAuth } from "@/lib/supabase/gate";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { signOut } from "@/app/auth/actions";
import { EmptyInboxArt, Landscape, PenIcon, PenUnderline } from "./bindu-art";
import { AvatarPicker, BotAvatar, suggestedAvatar } from "./bot-avatar";
import { defaultAvatar } from "@bindu/contracts/avatar";
import { ContextMenu } from "radix-ui";
import { useSwipeable } from "react-swipeable";
import { useWebHaptics } from "web-haptics/react";
import { ConnectionPanel } from "./connection-panel";
import { UpdateButton } from "./update-button";
import { disablePush, prepareApp } from "./notifications";
import { firstVisit, Welcome } from "./welcome";
import { SettingsDialog, WeeklyUsage } from "./settings-dialog";
import { AssistantImportDialog } from "./grok-import-dialog";
import { Chat } from "./chat";
import { useThemeSync } from "./theme-toggle";
import { Button } from "./ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { Input } from "./ui/input";
import { Switch } from "./ui/switch";
import { Textarea } from "./ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "./ui/dialog";
import { cn } from "@/lib/utils";
import { ariaKeys, comboFor, formatCombo, inTextField, modalOpen, listenForShortcuts, runShortcut, useApple, type ShortcutId } from "@/lib/shortcuts";
import { readStoredThemeChoice, saveThemeChoice, themeChoices } from "@/lib/theme";
import { ShortcutsDialog } from "./shortcuts-dialog";

export function BotShell({ account, clientAuth }: { account: Account; clientAuth: ClientAuth }) {
  // One in-memory cache per authenticated shell. Navigation keeps the shell mounted.
  const [queryClient] = useState(() => new QueryClient());
  const api = useMemo(() => createApi(clientAuth), [clientAuth]);
  const {data: bots, error: listError} = useQuery({
    queryKey: ["bots"],
    queryFn: ({signal}) => api.json<BotListItem[]>("/bots", {signal}),
    // Pick up scheduled turns and replies from chats without an open stream.
    refetchInterval: 15_000,
    retry: 1,
  }, queryClient);
  const error = !bots && listError ? message(listError) : undefined;
  const [modal, setModal] = useState<"new" | Bot | null>(null);
  const [visit, setVisit] = useState(() => firstVisit(account.id));
  const [settings, setSettings] = useState<"general" | "usage">();
  useThemeSync();
  const [importOpen, setImportOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const apple = useApple();
  useEffect(() => {
    // Push is optional. Keep chat available if service workers are disabled.
    void prepareApp(api).catch(() => {});
  }, [api]);
  const pathname = usePathname();
  const atBotList = pathname === "/bots";
  const [panel, setPanel] = useState<"bots" | "details" | null>(atBotList ? "bots" : null);
  const sidebar = panel === "bots";
  const schedules = panel === "details";
  const titleButton = useRef<HTMLButtonElement>(null);
  const active = atBotList ? bots?.[0] : bots?.find((bot) => botPath(bot.id) === pathname);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const searchButton = useRef<HTMLButtonElement>(null);
  const { trigger } = useWebHaptics();
  const filtered = bots?.filter((bot) => bot.name.toLowerCase().includes(query.trim().toLowerCase()));

  function showBots(open: boolean) {
    void trigger("selection");
    setPanel(open ? "bots" : null);
    setQuery("");
    setSearchOpen(false);
  }

  function showDetails(open: boolean) {
    void trigger("selection");
    setPanel(open ? "details" : null);
    if (!open) requestAnimationFrame(() => titleButton.current?.focus({ preventScroll: true }));
  }
  const swipe = useSwipeable({
    delta: 60,
    swipeDuration: 700,
    onSwiped: ({ dir, absX, absY, event }) => {
      if (!window.matchMedia("(width < 48rem)").matches || absX < absY * 2) return;
      if (event.target instanceof Element && event.target.closest(".chat-bubble, input, textarea, pre, table, [role=dialog], [role=menu]")) return;
      if (dir === "Right") {
        if (schedules) showDetails(false);
        else if (!sidebar) showBots(true);
      } else if (dir === "Left" && active) {
        if (sidebar) showBots(false);
        else if (!schedules) showDetails(true);
      }
    },
  });

  // Both routes share this authenticated shell. Next syncs usePathname with native
  // history, including Back and Forward, without replacing the bot list.
  function navigate(path: string) {
    showBots(path === "/bots");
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

  /** Focus whichever bot search field is on screen: the sidebar one on desktop, the dock one on phones. */
  function focusSearch() {
    requestAnimationFrame(() => {
      const field = [...document.querySelectorAll<HTMLInputElement>("nav[aria-label=Bots] input[type=search]")].find(input => input.offsetParent);
      field?.focus();
      field?.select();
    });
  }

  function botLinks() {
    return [...document.querySelectorAll<HTMLAnchorElement>("nav[aria-label=Bots] a[data-bot-link]")];
  }

  /** Move through the bot list with the arrow keys, like a menu. */
  function moveFocus(from: HTMLElement, step: 1 | -1) {
    const links = botLinks();
    const next = links[links.indexOf(from as HTMLAnchorElement) + step];
    if (next) next.focus();
    else if (step === -1 && searchOpen) focusSearch();
  }

  function openAdjacentBot(step: 1 | -1, event: KeyboardEvent) {
    // Alt+arrow moves the caret in a field with text, so leave typing alone.
    if (!bots?.length || (inTextField(event.target) && (event.target as HTMLInputElement).value)) return false;
    const index = active ? bots.findIndex(bot => bot.id === active.id) : -1;
    const next = bots[(index + step + bots.length) % bots.length];
    navigate(botPath(next.id));
  }

  // Page shortcuts pause while a dialog has focus, apart from the shortcut list itself.
  const unlessModal = (action: (event: KeyboardEvent) => boolean | void) => (event: KeyboardEvent) => modalOpen() ? false : action(event);
  const handleShortcut = useEffectEvent((id: ShortcutId, event: KeyboardEvent) => runShortcut({
    search: unlessModal(() => {
      if (window.matchMedia("(width < 48rem)").matches) showBots(true);
      else setSearchOpen(true);
      focusSearch();
    }),
    newBot: unlessModal(() => setModal("new")),
    newBotAlt: unlessModal(() => setModal("new")),
    previousBot: unlessModal(event => openAdjacentBot(-1, event)),
    nextBot: unlessModal(event => openAdjacentBot(1, event)),
    schedules: unlessModal(() => active ? showDetails(!schedules) : false),
    theme: unlessModal(() => {
      const index = themeChoices.indexOf(readStoredThemeChoice());
      saveThemeChoice(themeChoices[(index + 1) % themeChoices.length]);
    }),
    settings: unlessModal(() => setSettings("general")),
    help: () => {
      if (shortcutsOpen) return setShortcutsOpen(false);
      if (modalOpen()) return false;
      setShortcutsOpen(true);
    },
  }, id, event));
  useEffect(() => listenForShortcuts(handleShortcut), []);

  /** Patch just the edited fields and keep the cached last message. */
  async function updateBot(id: string, changes: Partial<BotSettings>) {
    const updated = await api.json<Bot>(botPath(id), patch(changes));
    await queryClient.cancelQueries({queryKey:["bots"]});
    queryClient.setQueryData<BotListItem[]>(["bots"], previous =>
      previous?.map(bot => bot.id === updated.id ? {...bot, ...updated} : bot));
  }

  async function save(settings: BotSettings) {
    if (modal && modal !== "new") {
      await updateBot(modal.id, settings);
    } else {
      const created = await api.json<Bot>("/bots", post(settings));
      await queryClient.cancelQueries({queryKey:["bots"]});
      queryClient.setQueryData<BotListItem[]>(["bots"], previous =>
        [...(previous ?? []).filter(bot => bot.id !== created.id), created]);
      navigate(botPath(created.id));
    }
    setModal(null);
  }

  // Wait for the account's bot list before deciding whether to introduce the app.
  if (atBotList && !bots && !error) return <main role="status" className="chat-loading grid min-h-svh place-items-center text-sm text-muted-foreground">Loading your bots…</main>;
  if (visit && atBotList && bots && (!bots.length || visit.installed)) {
    return <Welcome api={api} installed={visit.installed} empty={!bots.length} onFinish={create => {
      try { localStorage.setItem(visit.key, "done"); } catch { /* Storage is optional. */ }
      setVisit(null);
      if (create) setModal("new");
    }} />;
  }

  function logOut() {
    void disablePush(api).catch(() => {}).then(() => { queryClient.clear(); return signOut(); });
  }

  const displayName = account.name || account.label;
  const initial = displayName[0]?.toUpperCase();
  const profile = (mobile: boolean) => (
    <DropdownMenu onOpenChange={open => { if (open) void trigger("selection"); }}>
      <DropdownMenuTrigger asChild>
        <Button aria-label="Profile" variant="ghost" className={mobile ? "size-11 rounded-full bg-secondary p-0 md:hidden" : "hidden h-11 min-w-0 flex-1 justify-start gap-2.5 rounded-full px-1 md:flex"}>
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full md:bg-sidebar-accent">{initial}</span>
          {!mobile && <span className="truncate text-sm">{displayName}</span>}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" sideOffset={8} collisionPadding={8}
        className="w-64 rounded-2xl p-1.5 shadow-lg [&_[role=menuitem]]:min-h-11 [&_[role=menuitem]]:gap-2.5 [&_[role=menuitem]]:rounded-xl [&_[role=menuitem]]:px-3">
        <UpdateButton banner />
        <DropdownMenuItem onSelect={() => setSettings("usage")}>
          <PenIcon name="usage" /> Weekly usage <WeeklyUsage api={api} />
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => setSettings("general")}>
          <PenIcon name="general" /> Settings
          <DropdownMenuShortcut className="max-md:hidden">{formatCombo(comboFor("settings"), apple)}</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={logOut}><PenIcon name="logout" /> Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const search = (
    <label className="relative min-w-0 flex-1">
      <PenIcon name="search" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input type="search" aria-label="Search bots" placeholder="Search bots" value={query}
        autoFocus={searchOpen} className="h-11 rounded-full bg-background pl-9 md:h-10"
        onChange={(event) => {
          setQuery(event.target.value);
          setSearchOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter" && filtered?.[0]) {
            event.preventDefault();
            navigate(botPath(filtered[0].id));
            return;
          }
          if (event.key === "ArrowDown") {
            event.preventDefault();
            botLinks()[0]?.focus();
            return;
          }
          if (event.key !== "Escape") return;
          setQuery("");
          setSearchOpen(false);
          searchButton.current?.focus();
        }}
      />
    </label>
  );

  const header = (
    <header className="chat-header absolute inset-x-0 top-0 z-10 grid items-center px-3 sm:px-5">
      <Button variant="ghost" aria-label="Open navigation" size="icon-lg" className="size-11 rounded-full md:hidden" onClick={() => showBots(true)}><Menu /></Button>
      {active && <h1 aria-label={active.name} className="col-start-2 min-w-0">
        <button ref={titleButton} aria-expanded={schedules} aria-label={`Schedules for ${active.name}`} title={`Schedules and screen (${formatCombo(comboFor("schedules"), apple)})`}
          aria-keyshortcuts={ariaKeys(comboFor("schedules"))}
          className="bot-title flex h-11 max-w-full items-center gap-1.5 rounded-full pl-2 pr-4 text-[15px] font-semibold tracking-tight"
          onClick={() => showDetails(!schedules)}>
          <BotAvatar avatar={active.avatar ?? defaultAvatar} size={30} followPointer={false} />
          <span className="truncate">{active.name}</span>
        </button>
      </h1>}
    </header>
  );

  const shell = <div {...swipe} className="bot-shell flex h-dvh overflow-hidden max-md:touch-pan-y max-md:touch-pinch-zoom">
    <nav aria-label="Bots" className={cn("max-md:fixed max-md:inset-0 max-md:z-30 max-md:motion-safe:animate-[show-bots_180ms_ease-out] flex w-full shrink-0 flex-col bg-sidebar text-sidebar-foreground md:w-64 lg:w-72 xl:w-[19rem]", !sidebar && "max-md:hidden")}>
      <div className="flex shrink-0 items-center justify-between gap-2 p-3 md:justify-end md:py-4">
        {profile(true)}
        <div className="flex gap-2">
          <Button ref={searchButton} aria-label="Search bots" aria-expanded={searchOpen} title={`Search bots (${formatCombo(comboFor("search"), apple)})`}
            aria-keyshortcuts={ariaKeys(comboFor("search"))} variant="outline" size="icon-lg" className="hidden size-10 rounded-full md:inline-flex"
            onClick={() => { setQuery(""); setSearchOpen(!searchOpen); }}>
            <PenIcon name="search" className="size-5" />
          </Button>
          <Button aria-label="New bot" title={`New bot (${formatCombo(comboFor("newBot"), apple)})`} aria-keyshortcuts={`${ariaKeys(comboFor("newBot"))} ${ariaKeys(comboFor("newBotAlt"))}`} variant="outline" size="icon-lg" className="size-11 rounded-full md:size-10" onClick={() => setModal("new")}><PenIcon name="plus" className="size-5" /></Button>
        </div>
      </div>
      {searchOpen && <div className="hidden px-3 pb-2 md:flex">{search}</div>}
      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-2.5 pt-1 [scrollbar-width:thin]">
        {filtered?.map((bot) => (
          <ContextMenu.Root key={bot.id}>
            <ContextMenu.Trigger asChild>
              <Link {...shellLink(botPath(bot.id))} aria-current={bot.id === active?.id ? "page" : undefined}
                data-bot-link aria-keyshortcuts="Shift+F10" onKeyDown={(event) => {
                  if (event.shiftKey && event.key === "F10") {
                    event.preventDefault();
                    setModal(bot);
                  } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !event.altKey && !event.metaKey && !event.ctrlKey) {
                    event.preventDefault();
                    moveFocus(event.currentTarget, event.key === "ArrowDown" ? 1 : -1);
                  }
                }}
                className="flex min-w-0 shrink-0 items-center gap-2.5 rounded-2xl px-2.5 py-2.5 select-none hover:bg-sidebar-accent/65 data-[state=open]:bg-sidebar-accent aria-[current=page]:bg-sidebar-accent focus-visible:-outline-offset-2">
                <BotAvatar avatar={bot.avatar ?? defaultAvatar} size={48} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-semibold tracking-tight">{bot.name}</span>
                  {bot.lastMessage && <span className="block truncate text-sm text-muted-foreground">{bot.lastMessage}</span>}
                </span>
              </Link>
            </ContextMenu.Trigger>
            <ContextMenu.Portal>
              <ContextMenu.Content className="z-50 min-w-40 rounded-2xl border bg-popover p-1 text-popover-foreground shadow-lg" collisionPadding={8}>
                <ContextMenu.Item className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-xl px-3 text-sm outline-none data-highlighted:bg-accent" onSelect={() => setModal(bot)}>
                  <Pencil className="size-4" /> Edit bot
                </ContextMenu.Item>
              </ContextMenu.Content>
            </ContextMenu.Portal>
          </ContextMenu.Root>
        ))}
        {error && <p role="alert" className="p-3 text-sm text-destructive md:hidden">{error}</p>}
        {bots && bots.length > 0 && !filtered?.length && <p role="status" className="p-3 text-sm text-muted-foreground">No matching bots</p>}
        {bots?.length === 0 && <div className="mx-auto my-auto px-6 text-center md:hidden">
          <EmptyInboxArt />
          <h2 className="greeting">Create your first bot</h2>
          <p className="mt-3 text-sm text-muted-foreground">Tap + to choose a name and avatar.</p>
        </div>}
        <Landscape className="mx-auto mt-auto w-full max-w-80 shrink-0" />
      </div>
      <div className="mobile-dock flex shrink-0 items-center gap-3 p-3 md:mx-3 md:gap-2 md:px-0">
        {profile(false)}
        <ConnectionPanel api={api} />
        <UpdateButton />
        <div className="flex min-w-0 flex-1 md:hidden">{search}</div>
      </div>
    </nav>
    <section className={cn("flex min-w-0 flex-1 flex-col", sidebar && "max-md:invisible")}>
      {error ? <p role="alert" className="px-5 py-3 text-sm text-destructive">{error}</p> : null}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {active ? <Chat header={header} key={active.id} api={api} bot={active} fixture={clientAuth.mode === "fixture"}
            onRename={name => updateBot(active.id, {name})} showDetails={schedules} onCloseDetails={() => showDetails(false)} /> :
          <main className="flex min-w-0 flex-1 flex-col items-center justify-center gap-4 overflow-y-auto px-6 py-20 text-center">
            {header}
            <EmptyInboxArt />
            {bots === undefined ? <p className="text-sm text-muted-foreground">{error ? "Could not open Bindu." : "Loading your bots…"}</p> : !atBotList ? <><h2 className="font-semibold">Bot not found</h2><Link {...shellLink("/bots")} className="text-sm underline">Return to your bots</Link></> :
              <div><h2 className="greeting">Create your first bot</h2>
                <p className="mt-3 max-w-sm text-muted-foreground">Give it a name and a job. It can keep working even when you close this tab.</p>
                <Button className="mt-6 h-11 rounded-full px-5" onClick={() => setModal("new")}><PenIcon name="plus" /> Get started</Button>
              </div>
            }
          </main>}
      </div>
    </section>
    {settings && <SettingsDialog api={api} account={account} initial={settings} onSignOut={logOut}
      onImport={() => setImportOpen(true)} onShortcuts={() => setShortcutsOpen(true)} onClose={() => setSettings(undefined)} />}
    {shortcutsOpen && <ShortcutsDialog onClose={() => setShortcutsOpen(false)} />}
    {modal && <BotForm key={modal === "new" ? modal : modal.id} existing={modal === "new" ? undefined : modal} botCount={bots?.length ?? 0} onSave={save} onClose={() => setModal(null)}
      onImport={() => { setModal(null); setImportOpen(true); }} />}
    {importOpen && <AssistantImportDialog api={api} onClose={() => setImportOpen(false)}
      onImported={() => void queryClient.invalidateQueries({queryKey:["bots"]})} />}
  </div>;
  return <QueryClientProvider client={queryClient}>{shell}</QueryClientProvider>;
}

function BotForm({ existing, botCount, onSave, onClose, onImport }: { existing?: Bot; botCount: number; onSave: (settings: BotSettings) => Promise<void>; onClose: () => void; onImport: () => void }) {
  const [name, setName] = useState(existing?.name ?? "");
  const [avatar, setAvatar] = useState(() => existing ? existing.avatar ?? defaultAvatar : suggestedAvatar(botCount));
  const [instructions, setInstructions] = useState(existing?.instructions ?? "");
  const [consultation, setConsultation] = useState(existing?.consultation ?? "");
  const [consultationsEnabled, setConsultationsEnabled] = useState(existing?.consultationsEnabled ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true); setError(undefined);
    try { await onSave({name: name.trim(), instructions: instructions.trim(), avatar, consultation: consultation.trim(), consultationsEnabled}); }
    catch (cause) { setError(message(cause)); setBusy(false); }
  }
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
    <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto rounded-3xl sm:max-w-lg sm:p-6">
      <DialogHeader className="gap-3"><DialogTitle>{existing ? <>Bot <PenUnderline>settings</PenUnderline></> : <>New <PenUnderline>bot</PenUnderline></>}</DialogTitle><DialogDescription>Choose an avatar, name and optional instructions.</DialogDescription></DialogHeader>
      <form className="grid min-w-0 grid-cols-1 gap-2" onSubmit={submit}>
        <AvatarPicker avatar={avatar} onChange={setAvatar} disabled={busy} previewSize={96} />
        <label htmlFor="bot-name" className="font-medium">Name</label><Input id="bot-name" value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} />
        <label htmlFor="bot-instructions" className="font-medium">Instructions <span className="text-muted-foreground font-normal">(optional)</span></label><Textarea id="bot-instructions" value={instructions} onChange={(event) => setInstructions(event.target.value)} maxLength={20000} placeholder="How should your bot help?" />
        <div className="flex items-center justify-between gap-3 py-1">
          <label htmlFor="bot-consultations" className="font-medium">Allow other bots to ask for help</label>
          <Switch id="bot-consultations" checked={consultationsEnabled} onCheckedChange={setConsultationsEnabled} disabled={busy} />
        </div>
        <label htmlFor="bot-specialty" className="font-medium">Specialty <span className="text-muted-foreground font-normal">(optional)</span></label>
        <Input id="bot-specialty" value={consultation} onChange={event => setConsultation(event.target.value)} maxLength={botConsultationDescriptionMaxLength} placeholder="Check local forecasts" aria-describedby="bot-specialty-help" disabled={busy || !consultationsEnabled} />
        <p id="bot-specialty-help" className="text-sm text-muted-foreground">Help your other bots know when to ask this bot.</p>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <Button type="submit" className="mt-2 h-11 rounded-full" disabled={busy || !name.trim()}>{busy ? "Saving…" : existing ? "Save settings" : "Create bot"}</Button>
        {!existing && <p className="text-center text-sm text-muted-foreground"><button type="button" className="underline underline-offset-4 hover:text-foreground" disabled={busy} onClick={onImport}>Import from another assistant</button></p>}
      </form>
    </DialogContent>
  </Dialog>;
}
