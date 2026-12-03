"use client";
/** Companion's simple sign-in layout, adapted to Bindu's explicit auth modes. */
import { useActionState } from "react";
import { defaultAvatar } from "@bindu/contracts/avatar";
import { signInFixture, signInWithGoogle, signInWithPassword } from "@/app/auth/actions";
import type { AuthMode } from "@/lib/supabase/gate";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BotAvatar } from "./bot-avatar";

export function Landing({ mode, notice, passwordTestEnabled }: { mode: AuthMode; notice?: string; passwordTestEnabled: boolean }) {
  return <main className="flex min-h-svh flex-col items-center justify-center px-4 py-16">
    <div className="flex w-full max-w-sm flex-col items-center">
      <div aria-hidden className="flex items-end justify-center sm:gap-2">
        <BotAvatar avatar={{ shape: "cat", color: "#8b5cf6", material: "fluffy" }} size={80} followPointer="expressive" />
        <BotAvatar avatar={{ ...defaultAvatar, material: "fluffy" }} size={128} followPointer="expressive" />
        <BotAvatar avatar={{ shape: "barbell", color: "#f8a01c", material: "glass" }} size={80} followPointer="expressive" />
      </div>
      <h1 className="mt-8 text-2xl font-semibold tracking-tight">Bindu</h1>
      <p className="mt-2 text-center text-sm text-muted-foreground">Your personal assistant. Here, even when you’re away.</p>
      {notice && <p role="alert" className="mt-4 text-sm text-destructive">{notice}</p>}
      {mode === "oauth" && <form className="mt-8 w-full" action={signInWithGoogle}><Button type="submit" variant="outline" className="h-10 w-full">Sign in with Google</Button></form>}
      {(mode === "development" || passwordTestEnabled) && <PasswordSignIn />}
      {mode === "fixture" && <form action={signInFixture} className="mt-8 grid w-full gap-3">
        <p className="text-center text-xs text-muted-foreground">Demo mode · local test accounts</p>
        <Button name="user" value="alice" type="submit" className="h-10">Continue as Alice</Button>
        <Button name="user" value="bob" type="submit" className="h-10" variant="outline">Continue as Bob</Button>
      </form>}
    </div>
  </main>;
}
function PasswordSignIn() {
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
