import { BotShell } from "@/components/bot-shell";
import { Landing } from "@/components/landing";
import { authMode } from "@/lib/supabase/gate";
import { currentAccount } from "@/lib/supabase/server";
import { passwordTestAccount } from "@bindu/contracts/auth";
import { connection } from "next/server";
export default async function Home({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  await connection();
  const session = await currentAccount();
  if (!session) {
    const { error } = await searchParams;
    const mode = authMode();
    return <Landing mode={mode} passwordTestEnabled={mode === "oauth" && !!passwordTestAccount(process.env.BINDU_PASSWORD_TEST_ACCOUNT)}
      notice={error ? "Sign-in did not finish." : undefined} />;
  }
  return <BotShell {...session} />;
}
