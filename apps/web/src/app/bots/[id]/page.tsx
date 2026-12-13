import { BotShell } from "@/components/bot-shell";
import { currentAccount } from "@/lib/supabase/server";
import { connection } from "next/server";
import { redirect } from "next/navigation";
export default async function BotAddress() {
  await connection();
  const session = await currentAccount();
  if (!session) redirect("/");
  return <BotShell {...session} />;
}
