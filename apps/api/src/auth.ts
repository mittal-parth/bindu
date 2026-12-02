import { createHash } from "node:crypto";

/** Authenticate with Supabase, deriving a stable ID from the configured issuer and verified subject. */
export async function verifyOwner(header: string | null, env = process.env): Promise<string | null> {
  const token = /^Bearer ([^\s]+)$/i.exec(header ?? "")?.[1];
  if (!token) return null;
  if (env.BINDU_AUTH_MODE === "fixture") {
    return ["fixture-alice", "fixture-bob"].includes(token) ? token : null;
  }
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error("Supabase authentication is not configured");
  const issuer = new URL("/auth/v1", url).toString();
  const response = await fetch(issuer + "/user", {
    headers: { Authorization: "Bearer " + token, apikey: key },
    signal: AbortSignal.timeout(8_000),
  });
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw new Error("Authentication service unavailable");
  const user = await response.json() as { id?: unknown };
  if (typeof user.id !== "string" || !user.id) return null;
  return createHash("sha256").update(JSON.stringify([issuer, user.id])).digest("hex");
}
