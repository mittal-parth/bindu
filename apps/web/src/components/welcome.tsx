"use client";
/** An animated feature tour before optional device setup, kept out of existing chats. */
import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { ArrowRight, ArrowLeft, Pause, Play, RotateCcw } from "lucide-react";
import type { ApiClient } from "@/lib/api";
import { PenUnderline } from "./bindu-art";
import { Doodle, PencilDefs, Plane } from "./home/art";
import { installedApp, NotificationsPanel } from "./notifications";
import { Button } from "./ui/button";
import "./welcome.css";

const stories = [
  { name: "Create", title: "Create a", emphasis: "bot", bot: "marigold",
    detail: "Pick a name and a face. Then give your bot its first job in chat.",
    ask: "Pip, help me find a hands-on hobby.", reply: "How about a pottery class this weekend?" },
  { name: "Schedule", title: "Set a", emphasis: "routine", bot: "marigold",
    detail: "Tell your bot what to check and when. It keeps working even with Bindu closed.",
    ask: "Check for pottery classes every Friday at 8.", reply: "Two spots opened up for Saturday!" },
  { name: "Browse", title: "Explore the", emphasis: "web", bot: "summit",
    detail: "Your bot remembers your preferences as it browses. You can watch or take over.",
    ask: "Find a weekend trip from Bengaluru.", reply: "You prefer trains. How about Mysuru?" },
  { name: "Apps", title: "Connect your", emphasis: "apps", bot: "mango",
    detail: "Choose from 150+ apps to give your bot access to your favorite tools.",
    ask: "Log the receipts from my trip.", reply: "I found two in Gmail. Add them to Sheets?" },
] as const;

/** Each scene tells a small story without contacting an app or creating a real task. */
function StoryArt({ story }: { story: typeof stories[number] }) {
  return <div className="story-art" data-scene={story.name} aria-hidden>
    <PencilDefs />
    <svg className="story-sky" viewBox="0 0 400 244" fill="none" strokeWidth="2">
      <path d="M16 193C-12 87 92 10 213 14C331 18 399 107 382 197Q221 258 16 193Z" fill="var(--sky)" stroke="none"/>
      <g className="story-clouds">
        <use href="#cloud" transform="translate(45 40) scale(.55)"/>
        <use href="#cloud" transform="translate(283 29) scale(.6)"/>
      </g>
      {story.name === "Create" && <g className="story-sparks" strokeWidth="3">
        <path d="M143 60l-13-15m30 4-3-16m90 21 9-18m5 30 17-12"/>
        <path d="M195 37l6-21 7 19 16 5-17 6-5 19-6-18-18-6Z" fill="var(--butter)"/>
      </g>}
      {story.name === "Schedule" && <>
        <g transform="translate(16 12)">
          <g className="story-sun">
            <circle cx="290" cy="101" r="31" fill="var(--butter)" />
            <path d="M264 111l27-37-20 47 36-45-25 52 31-39-20 40 21-25" stroke="var(--tangerine)" strokeWidth="4" opacity=".66"/>
            <path d="M288 58l1-8M320 72l10-10M333 100l15-1M322 129l8 6M261 72l-9-10" strokeWidth="3"/>
          </g>
        </g>
        <g className="story-clock">
          <path d="M55 104Q37 98 48 84T75 86ZM100 84Q119 63 133 89Q136 99 123 104Z" fill="var(--poppy)"/>
          <path d="M63 151l-7 12m54-12 7 12M86 87v-8m-7 0 13-1"/>
          <path d="M87 86C36 87 38 161 89 159C139 157 135 84 87 86Z" fill="var(--color-sheet)"/>
          <path d="M86 93v5m1 49v5m-31-29h5m51 0h5M87 123l-16 9" strokeWidth="3"/>
          <path className="minute-hand" d="M87 123V102" strokeWidth="3"/>
          <path d="M36 95l-11-4m15-7-8-9m102 5 7-8m2 19 9-4"/>
        </g>
      </>}
      {story.name === "Browse" && <>
        <path d="M18 178L90 91L145 160L202 99L258 154L320 82L383 184" fill="var(--periwinkle)"/>
        <path d="M63 124L90 91L116 123L97 116L88 125L80 116Z M294 112L320 82L344 121L321 108L312 117Z" fill="var(--color-sheet)"/>
        <use href="#pine" transform="translate(66 189) scale(.53)" />
        <use href="#pine" transform="translate(323 186) scale(.66)" />
        <use href="#pine" transform="translate(349 192) scale(.45)" />
      </>}
      <path d="M13 179Q95 143 194 183Q309 141 388 181Q321 230 191 222Q82 225 13 179Z" fill="var(--mint)"/>
      <path d="M7 194Q90 153 206 194Q304 164 392 193C318 250 89 249 7 194Z" fill="var(--field)"/>
      <path d="M36 202Q112 165 188 205L80 220ZM243 212Q332 175 374 198L297 222Z" color="var(--leaf)" fill="url(#pencil-hatch)" stroke="none"/>
      {story.name !== "Create" && <use href="#daisy" transform="translate(68 211) rotate(-12) scale(.42)"/>}
      <use href="#grass" transform="translate(103 217) scale(.56)"/>
      {story.name !== "Create" && <use href="#daisy" transform="translate(314 208) rotate(15) scale(.53)"/>}
      <use href="#grass" transform="translate(336 204) scale(.55)"/>
    </svg>
    {story.name === "Browse" && <Plane />}
    {story.name === "Apps" && <>
      <Image loading="eager" unoptimized src="/art/apps/gmail.svg" alt="" width={60} height={60} />
      <Image loading="eager" unoptimized src="/art/apps/googlesheets.svg" alt="" width={60} height={60} />
    </>}
    {story.name === "Create" ? <div className="story-faces">
      <Doodle bot="mango" />
      <Doodle bot="summit" />
      <Doodle bot="marigold" />
      <span className="story-name">Pip</span>
    </div> : <Doodle bot={story.bot} working />}
  </div>;
}

/** The current dot is the playback clock. Reduced motion leaves the examples manual. */
function StoryTour({ onNext }: { onNext(): void }) {
  const [index, select] = useState(0);
  const [playback, setPlayback] = useState<"playing" | "paused" | "ended">("playing");
  const story = stories[index];
  function advance() {
    if (index === stories.length - 1) setPlayback("ended");
    else select(index + 1);
  }
  function toggle() {
    if (playback === "ended") select(0);
    setPlayback(playback === "playing" ? "paused" : "playing");
  }

  return <div className="welcome-note story-tour" data-playback={playback}>
    <StoryArt key={story.name} story={story} />
    <div className="story-copy" aria-live={playback === "playing" ? "off" : "polite"}>
      {stories.map((item, i) => <div key={item.name} className={i === index ? "current-story" : "invisible"}>
        <h2 className="sr-only">{item.title} {item.emphasis}</h2>
        <p>{item.detail}</p>
        <div className="welcome-exchange">
          <p><span className="sr-only">You asked </span>{item.ask}</p>
          <p><span className="sr-only">Bot replied </span>{item.reply}</p>
        </div>
      </div>)}
    </div>
    <div className="story-controls" role="group" aria-label="Explore Bindu">
      {stories.map(({name}, i) => <button key={name} aria-label={name} aria-pressed={i === index} onClick={() => {
        select(i);
        if (i !== index) setPlayback("playing");
      }}>
        {/* The current dot's invisible animation is the playback clock. */}
        <span key={i === index ? index : undefined} onAnimationEnd={i === index ? advance : undefined} />
      </button>)}
      <Button className="size-9 rounded-full text-muted-foreground motion-reduce:hidden" variant="ghost" size="icon" onClick={toggle}
        aria-label={playback === "ended" ? "Replay tour" : playback === "playing" ? "Pause tour" : "Play tour"}>
        {playback === "ended" ? <RotateCcw /> : playback === "playing" ? <Pause /> : <Play />}
      </Button>
    </div>
    <Button className="next-step" onClick={onNext}>Continue <ArrowRight /></Button>
  </div>;
}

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
  const heading = useRef<HTMLDivElement>(null);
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
    <div ref={heading} tabIndex={-1} className={`${setup ? "my-auto" : "story-stage"} outline-none`}>
      {setup ? <div className="welcome-note device-setup">
        <div className="setup-intro">
          <div className="welcome-post"><Doodle bot="mango" working /><Plane /></div>
          <h1>{installed ? <>Stay in <PenUnderline>touch</PenUnderline></> : <>Keep Bindu <PenUnderline>close</PenUnderline></>}</h1>
          {!installed && <p>For the best experience, install Bindu as a web app (PWA).</p>}
        </div>
        <div className="setup-actions">
          <NotificationsPanel api={api} busy={busy} setBusy={setBusy} welcome />
          <Button className="next-step" disabled={busy} onClick={() => onFinish(empty)}>
            {empty ? "Create my first bot" : "Open my bots"} <ArrowRight />
          </Button>
        </div>
      </div> : <StoryTour onNext={() => setSetup(true)} />}
    </div>
  </main>;
}
