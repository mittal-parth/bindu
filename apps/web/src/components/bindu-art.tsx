"use client";

/** Illustrations and pen marks shared across Bindu. */
import { useRef, type ReactNode } from "react";

/** Keep the pen stroke aligned with the word at every heading size. */
export function PenUnderline({ children }: { children: string }) {
  return <span className="relative inline-block">{children}
    <svg aria-hidden viewBox="0 0 56 9" preserveAspectRatio="none"
      className="pointer-events-none absolute -bottom-[0.42em] -left-1 h-[0.45em] w-[calc(100%+0.5rem)] fill-(--print)">
      <path d="M1 5Q22-1 53 2q4 .5 1 2Q29 3 2 7Q0 7 1 5M17 8Q34 4 49 6Q29 7 17 8"/>
    </svg>
  </span>;
}

/** A pen check for confirmed connections and active schedules. */
export function PenCheck() {
  return <svg aria-hidden viewBox="0 0 22 19" className="size-5 shrink-0 text-teal-700 dark:text-teal-300" fill="none">
    <path d="M2 10q3 1 6 6Q13 7 20 2" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
      pathLength="1" strokeDasharray="1" className="motion-safe:animate-[draw-check_320ms_ease-out]"/>
  </svg>;
}

/** Small alarm clock for an empty schedule list. */
export function ClockDoodle() {
  return <svg aria-hidden viewBox="0 0 56 48" className="h-10 w-auto text-foreground" fill="none"
    stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M17 37l-4 6m24-6 4 5M13 14l4 3m21-2 3-4"/>
    <path fill="var(--sun)" d="M10 16C2 9 14 0 19 7ZM35 6c5-7 17 2 10 9Z"/>
    <path fill="var(--paper)" d="M27 9C5 9 5 42 28 41c21-1 21-33-1-32Z"/>
    <path d="m27 16 1 10 7 2M4 22l-2 3m49-5 3 2M24 5l5-.5"/>
  </svg>;
}

const controls = {
  clock: <path d="M12 3C.2 3.5.5 21.5 12.4 21S23.8 2.7 12 3ZM12 7l-.2 5.2 4 2.4" />,
  general: <path d="M3 6.5l5-.2m5-.2 8-.3M3 17.6l9-.3m5-.3 4-.1M8 6.4c0-4 5.6-4.2 5.3-.2s-5.4 3.7-5.3.2ZM12 17c.1-4 5.8-3.9 5.5.3S11.8 21 12 17Z" />,
  account: <path d="M8 7c0-5.7 8.5-5.6 8.1.2S8 12.6 8 7Zm-4.6 14q.2-7.2 8.6-7.4 8.4.2 8.6 7" />,
  usage: <path d="M2 20l.4-8 4-.4.2 8.2zM10 20 9.5 4l4.8-.4.2 16.1zM18 20l-.3-11 4.2.3.1 10.5z"/>,
  memory: <path d="M4.5 3.5 15 3l4.5 4-.2 13-14.5.6zM9 9h5M9 13l6-.3M9 17l3-.1"/>,
  notifications: <path d="M3 18q3-4 3-8c0-7 11-8 12-1q.4 5 3 7.5zM10 20.5q2 3 5-.5M3 5l-1 2m17-4 2 2"/>,
  bots: <path d="M12 6.5 11.7 3m-1.4 0 2.9-.2M3 11q0-4 4-4l10-.5q4 0 4 4l-.3 6q-.1 3.5-4 3.5l-9.4.3q-4-.1-4-3.6ZM9 12v2.3m6-2.5v2.3M1 12.5v2m22-2.2v2" />,
  logout: <path d="M11 3.5 5 4Q3 4 3 6l.3 12q0 2 2 2l6 .2M9 12.2l12-.5m-4.5-4.4 4.6 4.4-4.2 4.8" />,
  update: <>
    <path d="M20 10a8.2 8.2 0 1 0-.8 6M20.5 4.5 20 10l-5.4-.4" />
    <path strokeWidth="1.8" d="m12 8.7-.2 6.6m-2.7-2.8 2.7 2.8 3-2.8" />
  </>,
  clip: <path d="M20.7 10.1c-2.4 2.2-6.3 6.8-9.3 9.5-5.7 5.1-12.1-1.9-7.3-7.2l9-9c3.9-3.6 9 1.2 5.5 5.1L10 17.2c-2.2 2.1-4.6-.4-2.7-2.5l7.5-7.4" />,
  mic: <>
    <path d="M8.6 5.6c.2-4.8 7.1-4.9 7.1-.1l-.2 5.2c-.3 5.1-7.3 4.6-7.1-.2zM4.7 10.3c0 9.9 14.1 10 14.6.2M12 18l.2 3.5m-3.6.4 6.6-.3" />
    <path strokeWidth="1.5" d="m8.7 6.7 2-.1m-2.1 3 1.5-.1" />
  </>,
  send: <path fill="currentColor" stroke="none" d="M10.8 7.5Q8 10 5.6 13c-1.3 1.4-3.1-.1-2-1.6Q7.3 6.8 11 3.6q1.1-1 2.2.1 3.6 4.4 7 7.5c1.3 1.3-.2 3-1.8 1.8q-2.8-2.2-5.2-5.4-.3 5.7.2 12.1c.1 2.2-2.6 2.3-2.7.2q-.4-6.1.1-12.4Z" />,
  apps: <path d="M3 4q0-1 1.2-1.1l4.4-.3q1.3 0 1.4 1.3l.2 4.8q0 1.2-1.2 1.3l-4.8.2Q3 10.2 3 9Z
    M14.2 3.8q0-1.3 1.4-1.1l4.5.4q1.2.1 1.1 1.3l-.3 4.7q-.1 1.1-1.3 1l-4.8-.2q-1.1 0-1-1.4Z
    M2.8 15q0-1.2 1.3-1.2l4.7.2q1.2.1 1.1 1.3l-.1 4.8q-.1 1.1-1.2 1.1l-4.8-.3q-1.2-.1-1.1-1.4Z
    M13.8 15.2q-.1-1.1 1-1.2l4.9-.4q1.1 0 1.2 1.2l.3 4.8q0 1.2-1.1 1.3l-4.9.2q-1.1.1-1.2-1.1Z" />,
  search: <>
    <path d="M10.9 2.9c-9.1-1-11.5 13.7-1.3 14.2 9.3.6 10.3-13.4.8-14.2" />
    <path strokeWidth="2.8" d="M15.4 15.1q2.3 2.9 5.6 5.8" />
  </>,
  plus: <path strokeWidth="2.6" d="M11.5 3.3q.8 8.1.5 17.5M3.2 12.6q7.2-.9 17.6-1.1" />,
  screen: <path d="M3.4 3.8q8.5-1 17.1-.6 1.7.1 1.6 1.8l-.3 10q0 1.7-1.7 1.7l-16.2.5q-1.7 0-1.7-1.8L1.9 5.6q0-1.6 1.5-1.8Z
    M9.3 8.6v2.7m5.5-2.9v2.7M12 17l.2 4m-4.4.3 8.5-.4" />,
};

/** Small pen drawings inherit the control's foreground, including inverted and disabled states. */
export function PenIcon({ name, className = "size-4" }: { name: keyof typeof controls; className?: string }) {
  return <svg aria-hidden viewBox="0 0 24 24" className={className} fill="none">
    <g stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">{controls[name]}</g>
  </svg>;
}

/** Small pen marks for the Apps directory and its matching chat cards. */
export function AppSparkle() {
  return <svg aria-hidden viewBox="0 0 28 24" className="inline-block h-[1.35em] w-auto align-middle" fill="none"
    stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round">
    <path fill="var(--sun)" d="M9 3q2 7 9 8-6 2-7 10-2-7-9-8 7-3 7-10Z"/>
    <path d="m22 2 .5 6M19 5.5l6-1m-4 11 3 2"/>
  </svg>;
}

/** The folded plane is drawn around its center so it can bank along the dashed line. */
function Plane() {
  return <g stroke="#241c1a" strokeWidth="4" strokeLinejoin="round" strokeLinecap="round">
    <path d="M-53-7L54-32L-2 35L-21 18L-35 34L-33 6Z" fill="#fffdf5" />
    <path d="M-52-7L54-32L-33 6Z" fill="#f07656" />
    <path d="M-33 6L54-32L-26 13L-35 34Z" fill="#5685cc" />
    <path d="M-35 34L-26 13L-21 18M-26 13L-2 35" fill="none" />
    <path d="M-42-6L-19-10L-34-3L4-15L-27-2" fill="none" stroke="#d33e28" strokeWidth="2" />
  </g>;
}

export function EmptyInboxArt() {
  return <BotPortrait>
    <svg aria-hidden viewBox="-75 -75 150 150" className="size-24 dark:invert dark:hue-rotate-180">
      <Plane />
    </svg>
  </BotPortrait>;
}

const flight = "M283 151C351 208 447 158 436 115C427 80 379 95 381 129C383 171 482 204 593 105";

/** Replay the paper plane's loop on hover, tap or keyboard activation. */
export function Landscape({ className }: { className: string }) {
  const plane = useRef<SVGGElement>(null);
  const accents = useRef<SVGPathElement>(null);

  function fly() {
    const target = plane.current;
    if (!target || target.getAnimations().length || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timing = { duration: 1450, easing: "ease-out" };
    target.animate([
      { offsetDistance: "100%", opacity: 1 },
      { offsetDistance: "100%", opacity: 0, offset: 0.09 },
      { offsetDistance: "0%", opacity: 0, offset: 0.1 },
      { offsetDistance: "7%", opacity: 1, offset: 0.18 },
      { offsetDistance: "100%", opacity: 1 },
    ], timing);
    accents.current?.animate([
      { opacity: 1 },
      { opacity: 0, offset: 0.09 },
      { opacity: 0, offset: 0.95 },
      { opacity: 1 },
    ], timing);
  }

  return <div className={`landscape ${className}`}>
    <button type="button" className="paper-flight" aria-label="Fly the paper plane"
      onPointerEnter={(event) => { if (event.pointerType === "mouse") fly(); }}
      onClick={fly}>
      <svg viewBox="0 0 960 320" aria-hidden>
        <path d={flight} fill="none" stroke="#241c1a" strokeWidth="3" strokeDasharray="11 12" strokeLinecap="round" />
        <g ref={plane} style={{ offsetPath: `path("${flight}")`, offsetDistance: "100%", offsetRotate: "auto 40deg" }}>
          <Plane />
        </g>
        <path ref={accents} d="M663 66l19-17m-15 24 17-5m-15 15 13 5" stroke="#241c1a" strokeWidth="3" strokeLinecap="round" />
      </svg>
    </button>
  </div>;
}

/** Keep the ink accents outside the live character's canvas and pointer target. */
export function BotPortrait({ children }: { children: ReactNode }) {
  return <div className="bot-portrait relative isolate flex items-center justify-center">
    <svg aria-hidden viewBox="0 0 200 116" overflow="visible" className="pointer-events-none absolute -z-10 h-[125%] max-w-none" fill="none">
      <g className="portrait-brush" fill="var(--sun)">
        <path opacity=".26" d="M16 76Q50 34 164 21L152 27L175 23L167 30L182 32L171 36L187 36L180 43L187 47Q125 49 35 92L49 80L22 87L28 81L13 85Z"/>
        <path opacity=".45" d="M21 65Q74 29 167 18Q96 30 21 65M46 92Q100 61 185 48Q104 67 46 92"/>
      </g>
      <g className="portrait-doodle" stroke="var(--ink)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M48 36l-11-7m17 0-6-15m14 10 2-8M151 78q13-5 14-13c2-9-9-5-7 1q2 6 18 5"/>
        <path fill="var(--sun)" d="M154 19l5 9 10 3-9 4-3 10-4-9-10-3 9-4zM34 69l3 7 8 1-6 5 1 8-7-5-8 3 3-8-5-6 8 1z"/>
      </g>
    </svg>
    {children}
  </div>;
}
