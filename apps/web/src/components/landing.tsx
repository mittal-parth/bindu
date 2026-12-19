"use client";
/** Keep each sign-in method behind its configured auth mode. */
import Link from "next/link";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { useFormStatus } from "react-dom";
import { useActionState } from "react";
import { signInFixture, signInWithGoogle, signInWithPassword } from "@/app/auth/actions";
import type { AuthMode } from "@/lib/supabase/gate";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ThemeToggle } from "./theme-toggle";
import { PenUnderline } from "./bindu-art";
import { Doodle, Hills, PencilDefs } from "./home/art";
import { followPointer } from "./home/motion";
import "./welcome.css";

export function SignIn({ mode, notice, passwordTestEnabled }: { mode: AuthMode; notice?: string; passwordTestEnabled: boolean }) {
  return <main className="welcome">
    <header>
      <Link href="/" className="flex min-h-11 items-center gap-2 text-sm font-medium hover:underline"><ArrowLeft size={17} /> Back home</Link>
      <ThemeToggle />
    </header>
    <div className="welcome-note">
      <span aria-hidden className="bindu-mark mx-auto block size-24 bg-[url('/bindu.svg')] bg-contain bg-no-repeat" />
      <h1>Welcome to <PenUnderline>Bindu</PenUnderline></h1>
      <p>Sign in to meet your team of bots.</p>
      {notice && <p role="alert" className="mt-4 text-sm text-destructive">{notice}</p>}
      {mode === "oauth" && <form action={signInWithGoogle}><GoogleSignIn /></form>}
      {(mode === "development" || passwordTestEnabled) && <PasswordSignIn />}
      {mode === "fixture" && <form action={signInFixture}>
        <Button name="user" value="alice" type="submit">Continue as Alice <ArrowRight /></Button>
        <Button name="user" value="bob" type="submit" variant="outline">Continue as Bob</Button>
        <p className="text-xs text-muted-foreground">Demo mode · local test accounts</p>
      </form>}
    </div>
    <div className="welcome-field" aria-hidden>
      <PencilDefs />
      <Hills />
      {(["mango", "marigold", "summit"] as const).map(bot =>
        <span key={bot} ref={followPointer}><Doodle bot={bot} working /></span>)}
    </div>
  </main>;
}

function GoogleSignIn() {
  const { pending } = useFormStatus();
  return <Button type="submit" disabled={pending}>{pending ? "Signing in…" : "Sign in with Google"} <ArrowRight /></Button>;
}

function PasswordSignIn() {
  const [state, action, pending] = useActionState(signInWithPassword, { error: "" });
  return <form action={action} className="text-left">
    <label className="text-sm text-muted-foreground" htmlFor="email">Email address</label>
    <Input id="email" name="email" type="email" autoComplete="username" required />
    <label className="text-sm text-muted-foreground" htmlFor="password">Password</label>
    <Input id="password" name="password" type="password" autoComplete="current-password" required />
    {state.error && <p className="text-sm text-destructive" role="alert">{state.error}</p>}
    <Button type="submit" className="mt-2" disabled={pending}>{pending ? "Signing in…" : "Sign in"} <ArrowRight /></Button>
  </form>;
}
