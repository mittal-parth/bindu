"use server";
/** Server actions restrict password or fixture login to their configured mode. */
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { authMode, fixtureAccount, fixtureCookie, publicOrigin } from "@/lib/supabase/gate";
export type SignInState = { error: string };
export async function signInWithPassword(_previous: SignInState, data: FormData): Promise<SignInState> {
  if (authMode() !== "development") return { error: "Password sign-in is disabled." };
  const email = data.get("email"), password = data.get("password");
  if (typeof email !== "string" || !email.trim() || typeof password !== "string" || !password) {
    return { error: "Enter an email and a password." };
  }
  try {
    const supabase = await createClient();
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    if (error) return { error: "That email and password did not sign in." };
  } catch {
    return { error: "Sign-in is not available." };
  }
  redirect("/");
}
export async function signInWithGoogle() {
  if (authMode() !== "oauth") redirect("/");
  let destination: string | null = null;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: new URL("/auth/callback", publicOrigin()).href },
    });
    if (!error) destination = data.url;
  } catch { /* Redirect to a generic configuration error below. */ }
  redirect(destination ?? "/?error=google");
}
export async function signInFixture(data: FormData) {
  const user = data.get("user");
  if (typeof user !== "string" || !fixtureAccount(user)) redirect("/");
  (await cookies()).set(fixtureCookie, user, { httpOnly: true, sameSite: "lax", secure: publicOrigin().protocol === "https:", path: "/" });
  redirect("/");
}
export async function signOut() {
  if (authMode() === "fixture") (await cookies()).delete(fixtureCookie);
  else {
    try { const supabase = await createClient(); await supabase.auth.signOut({ scope: "local" }); }
    catch { /* Login screen will handle unavailable provider. */ }
  }
  redirect("/");
}
