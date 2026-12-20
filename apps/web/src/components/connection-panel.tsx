"use client";
/** Account-wide app connections, shared by all bots. */
import { useEffect, useMemo, useRef, useState } from "react";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ManagedApp } from "@bindu/contracts";
import { ChevronDown, ChevronRight, XIcon } from "lucide-react";
import { useSwipeable } from "react-swipeable";
import { useWebHaptics } from "web-haptics/react";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "./ui/dialog";
import { type ApiClient, message } from "@/lib/api";
import { Button } from "./ui/button";
import { AppSparkle, BotPortrait, PenIcon, PenUnderline } from "./bindu-art";
import { BotAvatar } from "./bot-avatar";
import { AppIcon, AppRow, useConnections } from "./app-connections";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";

const groups: [string, RegExp][] = [
  ["Productivity", /task management|productivity|scheduling|calendar|notes|project management|time tracking/],
  ["Communication", /email|team chat|video conferencing|communication|team collaboration|phone|notifications/],
  ["Design & media", /design|video & audio|social media|entertainment/],
  ["Developer tools", /developer tools|server monitoring|databases|app build/],
  ["Files & documents", /storage|document|spreadsheet|signatures|content & files/],
  ["Sales & marketing", /crm|sales|marketing|ads|analytics|support|ecommerce/],
  ["Finance", /payment|accounting|invoice|fundraising/],
];

const popular = ["gmail","googlecalendar","googledrive","notion","slack","linear"];
function category(app: ManagedApp) {
  return groups.find(([,pattern]) => app.categories.some(name => pattern.test(name)))?.[0] ?? "Other";
}
type Props = { api: ApiClient };

/** Warm the managed directory independently of the user's live connection status. */
function directory(api: ApiClient) {
  return queryOptions({
    queryKey: ["managed-apps"],
    queryFn: () => api.json<ManagedApp[]>("/connections/apps"),
    staleTime: 30 * 60_000,
    gcTime: 60 * 60_000,
    retry: false,
  });
}

export function ConnectionPanel({ api }: Props) {
  const client = useQueryClient();
  useEffect(() => { void client.prefetchQuery(directory(api)); }, [api, client]);
  const [open, setOpen] = useState(false);
  const { trigger } = useWebHaptics();
  function changeOpen(next: boolean) {
    void trigger("light");
    setOpen(next);
  }
  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogTrigger asChild>
      <Button aria-label="Connections" title="Connections" size="icon-lg" variant="outline" className="size-11 gap-2 rounded-full md:h-10 md:w-auto md:px-4"><PenIcon name="apps" className="size-[18px]" /><span className="hidden md:inline">Apps</span></Button>
    </DialogTrigger>
    <DialogContent showCloseButton={false} className="overflow-hidden rounded-3xl p-0 max-md:top-auto max-md:bottom-0 sm:max-w-none max-md:max-w-none max-md:motion-safe:data-[state=open]:animate-[show-apps_180ms_ease-out] max-md:motion-safe:data-[state=closed]:animate-[hide-apps_150ms_ease-in] max-md:translate-y-0 max-md:rounded-b-none md:max-w-[min(94vw,1024px)]">
      <AppList api={api} onClose={() => changeOpen(false)} />
    </DialogContent>
  </Dialog>;
}

function AppList({ api, onClose }: Props & { onClose: () => void }) {
  const list = useRef<HTMLDivElement>(null);
  const atTop = useRef(false);
  const swipe = useSwipeable({
    delta: 64,
    swipeDuration: 700,
    onTouchStartOrOnMouseDown: () => { atTop.current = !list.current?.scrollTop; },
    onSwipedDown: ({ absX, absY }) => {
      if (atTop.current && absY > absX * 2) onClose();
    },
  });
  const connections = useConnections(api);
  const { data: apps, error: loadError, refetch } = useQuery(directory(api));
  const [error, setError] = useState<string>();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("All");
  const [messages, setMessages] = useState<{subject: string; body: string}[]>();
  const problem = error || connections.error || (loadError && message(loadError));
  const { catalog, categories, byApp } = useMemo(() => {
    const catalog = apps ?? [];
    const byApp = new Map(catalog.map(app => [app, category(app)]));
    const present = new Set(byApp.values());
    const categories = [...groups.map(([name]) => name), "Other"].filter(name => present.has(name));
    return { catalog, categories, byApp };
  }, [apps]);
  const connected = catalog.filter(app => connections.rows?.some(row => row.app === app.slug && row.status === "connected"));
  const demo = connections.rows?.find(row => row.app === "fixture-inbox" && row.status === "connected");
  const query = search.trim().toLowerCase();
  const visible = query ? catalog.filter(app => [app.name,app.slug,app.description,...app.categories].some(value => value.toLowerCase().includes(query))) : catalog;
  const tabs = ["All", ...categories.slice(0,4)];
  const more = categories.slice(4);
  const sections: [string, ManagedApp[]][] = [];
  if (filter !== "All") {
    sections.push([filter, visible.filter(app => filter === "Connected" ? connected.includes(app) : byApp.get(app) === filter)]);
  } else if (search.trim()) {
    sections.push(["Search results", visible]);
  } else {
    const featured = popular.flatMap(slug => visible.filter(app => app.slug === slug));
    if (featured.length) sections.push(["Popular apps", featured]);
    for (const name of categories) sections.push([name, visible.filter(app => !featured.includes(app) && byApp.get(app) === name)]);
  }
  function select(name: string) {
    setFilter(name);
    setSearch("");
    list.current?.scrollTo(0,0);
  }
  const chip = (selected: boolean) => "shrink-0 rounded-full px-3.5 py-2 text-sm font-medium transition-colors " +
    (selected ? "bg-foreground text-background" : "bg-foreground/[0.06] hover:bg-foreground/10");

  return <section {...swipe} className="flex h-[88dvh] max-h-[860px] min-w-0 flex-col pb-[max(1rem,env(safe-area-inset-bottom))]">
    <header className="min-w-0 px-5 pt-3 md:px-9 md:pt-6">
      <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-muted-foreground/35 md:hidden" />
      <div className="flex items-center gap-1 sm:gap-2">
        <DialogTitle className="whitespace-nowrap text-base min-[360px]:text-lg md:text-xl">
          Connect <PenUnderline>apps</PenUnderline>
        </DialogTitle>
        <Button variant="ghost" className="ml-auto gap-1 rounded-full px-1 text-xs text-muted-foreground min-[360px]:px-2 min-[360px]:text-sm" aria-pressed={filter === "Connected"}
          onClick={() => select(filter === "Connected" ? "All" : "Connected")}>
          <span className="mr-2 hidden -space-x-1.5 sm:flex [&>span:nth-child(odd)]:-rotate-6 [&>span:nth-child(even)]:rotate-3">{connected.slice(0,4).map(app => <AppIcon key={app.slug} app={app} small/>)}</span>
          {connected.length} connected <ChevronRight/>
        </Button>
        <DialogClose asChild><Button aria-label="Close connections" size="icon-lg" variant="ghost" className="rounded-full"><XIcon className="size-5"/></Button></DialogClose>
      </div>
      <DialogDescription className="sr-only">All your bots can use apps connected to your account.</DialogDescription>
      <label className="mt-5 flex h-11 items-center gap-2.5 rounded-full border border-foreground/15 bg-foreground/[0.045] px-4 text-muted-foreground focus-within:outline-2 focus-within:outline-ring">
        <PenIcon name="search" className="size-4 shrink-0"/>
        <input data-slot="app-search" type="search" aria-label="Search apps" placeholder="Search apps" className="min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground"
          value={search} onChange={event => {setSearch(event.target.value); list.current?.scrollTo(0,0);}}/>
      </label>
      <div className="flex gap-2 overflow-x-auto pt-3 pb-2 [scrollbar-width:none]">
        {tabs.map(name => <button key={name} className={chip(filter === name)} aria-pressed={filter === name} onClick={() => select(name)}>{name}</button>)}
        {!!more.length && <DropdownMenu><DropdownMenuTrigger className={chip(more.includes(filter)) + " flex items-center gap-1"}>
          {more.includes(filter) ? filter : "More"} <ChevronDown className="size-4"/>
        </DropdownMenuTrigger><DropdownMenuContent align="end">
          {more.map(name => <DropdownMenuItem key={name} onSelect={() => select(name)}>{name}</DropdownMenuItem>)}
        </DropdownMenuContent></DropdownMenu>}
      </div>
    </header>
    <div ref={list} className="min-h-0 flex-1 space-y-9 overflow-y-auto overscroll-contain px-5 pt-5 pb-4 md:px-9">
      {problem && <div role="alert" className="flex items-center gap-3 text-destructive">{problem}
        <Button variant="outline" onClick={() => {setError(undefined); if (loadError) void refetch(); void connections.refresh();}}>Retry</Button></div>}
      {!apps && !problem && <p role="status">Loading apps…</p>}
      {apps && !problem && (filter !== "Connected" || connections.rows) && !sections.some(([,items]) => items.length > 0) &&
        <div className="flex flex-col items-center pt-6 text-muted-foreground">
          <BotPortrait><BotAvatar avatar={{shape:"magnifier", color:"#14b3a5"}} size={74} still/></BotPortrait>
          <p role="status">{filter === "Connected" && !search.trim() ? "No apps connected yet." : "No matching apps."}</p>
        </div>}
      {sections.map(([name,items]) => {
        if (!items.length) return null;
        const limited = filter === "All" && !search.trim() && items.length > 6;
        return <section key={name}>
          <div className="mb-5 flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-base font-medium">{name}{name === "Popular apps" && <AppSparkle/>}</h2>
            {limited && <button className="text-muted-foreground hover:text-foreground" onClick={() => select(name)}>View all</button>}
          </div>
          <div className="grid grid-cols-1 gap-x-10 gap-y-6 md:grid-cols-2">
            {(limited ? items.slice(0,6) : items).map(app => <AppRow key={app.slug} app={app} state={connections}/>)}
          </div>
        </section>;
      })}
      {demo && <Button variant="secondary" onClick={async () => {
        try {setMessages((await api.json<{messages: {subject:string; body:string}[]}>(`/connections/${demo.id}/read`)).messages);}
        catch (cause) {setError(message(cause));}
      }}>Read inbox</Button>}
      {demo && messages?.map(item => <div key={item.subject}><p>{item.subject}</p><p>{item.body}</p></div>)}
    </div>
  </section>;
}
