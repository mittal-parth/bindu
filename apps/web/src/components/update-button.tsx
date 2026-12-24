"use client";

/** Check the deployed web build and offer a reload without losing unfinished input. */
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { PenIcon } from "./bindu-art";
import { Button } from "./ui/button";
import { DropdownMenuItem } from "./ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";

async function checkForUpdate({ signal }: { signal: AbortSignal }) {
  const response = await fetch("/api/version", {
    cache: "no-store", signal: AbortSignal.any?.([signal, AbortSignal.timeout(8000)]) ?? signal,
  });
  if (!response.ok) throw new Error("Version check failed");
  const { version } = await response.json();
  if (typeof version !== "string" || !version) throw new Error("Missing build version");
  return version !== process.env.BINDU_WEB_BUILD;
}

/** The sidebar owns automatic checks. Other surfaces share the result and can recheck on demand. */
function useWebUpdate(watch?: "sidebar" | "profile", checkOnOpen = false) {
  const [error, setError] = useState("");
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const { data: available, refetch } = useQuery({
    queryKey: ["web-version"],
    queryFn: checkForUpdate,
    enabled: watch !== undefined,
    refetchInterval: watch === "sidebar" ? 60_000 : false,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
    networkMode: "always",
    retry: false,
  });

  useEffect(() => {
    if (watch !== "sidebar") return;
    // React Query observes visibility changes. A visible window can also regain focus
    // without switching tabs, and restoring from the back/forward cache skips mount.
    function check() { void refetch({ cancelRefetch: false }); }
    function restore(event: PageTransitionEvent) { if (event.persisted) check(); }
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", restore);
    };
  }, [watch, refetch]);

  useEffect(() => {
    // Opening the mobile bot list can happen between automatic checks.
    if (checkOnOpen) void refetch({ cancelRefetch: false });
  }, [checkOnOpen, refetch]);

  async function run(action: "check" | "update") {
    setError("");
    setBusy(true);
    // Recheck before reloading in case the phone is offline or the release rolled back.
    const latest = await refetch({ cancelRefetch: false });
    setBusy(false);
    if (latest.isError) return setError("Couldn’t reach Bindu. Check your connection and try again.");
    setChecked(true);
    if (action !== "update" || !latest.data) return;
    // The bot list and Settings can cover a chat that still holds unfinished input.
    if (document.querySelector('form[data-unsent="true"]')) {
      return setError("Send or clear your unfinished message or answer before updating.");
    }
    window.location.reload();
  }

  return { available, busy, checked, error, clearError: () => setError(""), run };
}

export function UpdateButton({ banner = false, checkOnOpen = false }: { banner?: boolean; checkOnOpen?: boolean }) {
  const { available, busy, error, clearError, run } = useWebUpdate(banner ? "profile" : "sidebar", checkOnOpen);
  if (!available) return null;
  if (banner) return <>
    <DropdownMenuItem disabled={busy} aria-busy={busy}
      className="min-h-11 cursor-pointer justify-between rounded-xl bg-(--sun)/20 px-2.5 text-[13px] font-medium whitespace-nowrap focus:bg-(--sun)/35 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onSelect={event => { event.preventDefault(); void run("update"); }}>
      New update available
      <span className="min-w-15 rounded-full bg-(--sun) px-2 py-1 text-center text-xs text-black!">{busy ? "Wait…" : "Update"}</span>
    </DropdownMenuItem>
    {error && <p role="alert" className="px-2.5 py-2 text-sm">{error}</p>}
  </>;

  return <>
    <Button aria-label="Update Bindu" title="Update Bindu" size="icon-lg" disabled={busy} aria-busy={busy}
      className="size-11 rounded-full bg-(--sun) text-black hover:bg-(--sun) hover:brightness-95 md:size-10"
      onClick={() => void run("update")}>
      <PenIcon name="update" className="size-[22px]" />
    </Button>
    {error && <Dialog open onOpenChange={clearError}>
      <DialogContent className="rounded-3xl p-6">
        <DialogHeader>
          <DialogTitle>Update Bindu</DialogTitle>
          <DialogDescription>{error}</DialogDescription>
        </DialogHeader>
        <Button className="h-11 rounded-full" onClick={clearError}>Got it</Button>
      </DialogContent>
    </Dialog>}
  </>;
}

/** Allow a manual check even when no update has been detected yet. */
export function WebUpdatesPanel() {
  const { available, busy, checked, error, run } = useWebUpdate();
  return <div className="space-y-3 py-3">
    <p role="status" className="text-sm text-muted-foreground">
      {available ? "An update is available." : checked && !error ? "Bindu is up to date." : "Check for a new version of Bindu."}
    </p>
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" className="h-11 rounded-full bg-background px-4" disabled={busy} aria-busy={busy}
        onClick={() => void run("check")}>Check for updates</Button>
      {available && <Button className="h-11 rounded-full px-4" disabled={busy} aria-busy={busy}
        onClick={() => void run("update")}>Update Bindu</Button>}
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </div>;
}
