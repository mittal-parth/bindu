"use client";
/** Companion's simple sign-in layout, adapted to Bindu's explicit auth modes. */
import { useActionState } from "react";
import { Bot, Orbit, Sparkles } from "lucide-react";
import { signInFixture, signInWithGoogle, signInWithPassword } from "@/app/auth/actions";
import type { AuthMode } from "@/lib/supabase/gate";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
export function Landing({ mode, notice }: { mode: AuthMode; notice?: string }) {
  return <main className="flex min-h-svh flex-col items-center justify-center px-6 py-16">
    <div className="flex w-full max-w-sm flex-col items-center">
      <div aria-hidden className="flex items-end justify-center gap-3">
        <div className="flex size-16 items-center justify-center rounded-[40%] bg-violet-200 text-violet-700 rotate-[-12deg]"><Sparkles size={30} /></div>
        <div className="flex size-24 items-center justify-center rounded-[32%] bg-blue-200 text-blue-700"><Bot size={48} /></div>
        <div className="flex size-16 items-center justify-center rounded-[40%] bg-amber-200 text-amber-700 rotate-12"><Orbit size={32} /></div>
      </div>
      <h1 className="mt-8 text-2xl font-semibold tracking-tight">Bindu</h1>
      <p className="mt-2 text-center text-sm text-muted-foreground">Your personal assistant. Here, even when you’re away.</p>
      {notice && <p role="alert" className="mt-4 text-sm text-destructive">{notice}</p>}
      {mode === "oauth" && <form className="mt-8 w-full" action={signInWithGoogle}><Button type="submit" variant="outline" className="h-10 w-full">Sign in with Google</Button></form>}
      {mode === "development" && <DevSignIn />}
      {mode === "fixture" && <form action={signInFixture} className="mt-8 grid w-full gap-3">
        <p className="text-center text-xs text-muted-foreground">Local testing · fixture accounts only</p>
        <Button name="user" value="alice" type="submit" className="h-10">Continue as Alice</Button>
        <Button name="user" value="bob" type="submit" className="h-10" variant="outline">Continue as Bob</Button>
      </form>}
    </div>
  </main>;
}
function DevSignIn() {
  const [state, action, pending] = useActionState(signInWithPassword, { error: "" });
  return <form action={action} className="mt-8 grid w-full gap-3">
    <label className="text-sm text-muted-foreground" htmlFor="email">Email</label>
    <Input id="email" name="email" type="email" autoComplete="username" required />
    <label className="text-sm text-muted-foreground" htmlFor="password">Password</label>
    <Input id="password" name="password" type="password" autoComplete="current-password" required />
    {state.error && <p className="text-sm text-destructive" role="alert">{state.error}</p>}
    <Button type="submit" disabled={pending}>{pending ? "Signing in…" : "Sign in"}</Button>
  </form>;
}
