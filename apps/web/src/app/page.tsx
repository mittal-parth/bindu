import { BotShell } from "@/components/bot-shell";
import { Landing } from "@/components/landing";
import { authMode } from "@/lib/supabase/gate";
import { currentAccount } from "@/lib/supabase/server";
import { connection } from "next/server";
export default async function Home({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  await connection();
  const session = await currentAccount();
  if (!session) {
    const { error } = await searchParams;
    return <Landing mode={authMode()} notice={error ? "Sign-in did not finish." : undefined} />;
  }
  return <BotShell {...session} />;
}
