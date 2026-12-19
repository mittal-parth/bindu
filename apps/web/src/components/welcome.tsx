"use client";
/** A short example before optional device setup, kept out of existing chats. */
import { useEffect, useRef, useState } from "react";
import { ArrowRight, ArrowLeft } from "lucide-react";
import type { ApiClient } from "@/lib/api";
import { PenUnderline } from "./bindu-art";
import { Doodle, Plane } from "./home/art";
import { installedApp, NotificationsPanel } from "./notifications";
import { Button } from "./ui/button";
import "./welcome.css";

const examples = [
  { bot: "marigold", job: "Research", prompt: "Check for pottery classes every Friday.", reply: "Two spots just opened up for Saturday. Want the link?" },
  { bot: "mango", job: "Inbox", prompt: "Check Gmail for urgent emails.", reply: "Mira needs a headcount by noon. Shall I draft a reply?" },
  { bot: "summit", job: "Travel", prompt: "Plan a weekend by train from Bengaluru.", reply: "How about Mysuru? Visit the palace, then walk by the lake." },
] as const;

/** The installed app may have separate storage and its own notification permission. */
export function firstVisit(accountId: string) {
  if (typeof window === "undefined") return null;
  const installed = installedApp();
  const key = `bindu:welcome:${accountId}:${installed ? "app" : "web"}`;
  try {
    return localStorage.getItem(key) ? null : { key, installed };
  } catch {
    return null;
  }
}

export function Welcome({ api, installed, empty, onFinish }: {
  api: ApiClient; installed: boolean; empty: boolean; onFinish(create: boolean): void;
}) {
  const [setup, setSetup] = useState(installed);
  const [busy, setBusy] = useState(false);
  const [example, setExample] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [setup]);
  return <main className="welcome">
    <header>
      {setup && !installed ? <Button variant="ghost" className="h-11" onClick={() => setSetup(false)} disabled={busy}>
        <ArrowLeft /> Back
      </Button> : <span className="flex items-center gap-1 text-xl font-bold tracking-tight">
        <span aria-hidden className="bindu-mark size-10 bg-[url('/bindu.svg')] bg-contain bg-no-repeat" />Bindu
      </span>}
      <Button variant="ghost" className="h-11" disabled={busy} onClick={() => onFinish(false)}>Skip</Button>
    </header>
    <div className="welcome-note">
      {setup ? <>
        <div className="welcome-post"><Doodle bot="mango" working /><Plane /></div>
        <h1 ref={heading} tabIndex={-1} className="outline-none">Stay in <PenUnderline>touch</PenUnderline></h1>
        <div className="mx-auto mt-8 max-w-sm">
          <NotificationsPanel api={api} busy={busy} setBusy={setBusy} welcome />
        </div>
        <Button className="next-step mt-6" disabled={busy} onClick={() => onFinish(empty)}>
          {empty ? "Create my first bot" : "Open my bots"} <ArrowRight />
        </Button>
      </> : <>
        <h1 ref={heading} tabIndex={-1} className="outline-none">Give a bot a <PenUnderline>job</PenUnderline></h1>
        <p>Name your bot and ask in chat. It keeps working even when you’re away.</p>
        <div className="welcome-examples" role="group" aria-label="Example chats">
          {examples.map(({ bot, job }, index) => <button key={bot} aria-pressed={example === index} onClick={() => setExample(index)}>
            <Doodle bot={bot} working />{job}
          </button>)}
        </div>
        <div aria-live="polite" aria-atomic className="welcome-exchange">
          {examples.map(({ bot, prompt, reply }, index) => <div key={bot} className={example === index ? "active-example" : "invisible"}>
            <p><span className="sr-only">You asked </span>{prompt}</p>
            <p><span className="sr-only">Bot replied </span>{reply}</p>
          </div>)}
        </div>
        <Button className="next-step" onClick={() => setSetup(true)}>Continue <ArrowRight /></Button>
      </>}
    </div>
  </main>;
}
