"use client";

/** Offer a fresh page only when the deployed web build differs from this window. */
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

export function UpdateButton({ banner = false }: { banner?: boolean }) {
  const [notice, setNotice] = useState("");
  const [updating, setUpdating] = useState(false);
  const { data: available, refetch } = useQuery({
    queryKey: ["web-version"],
    queryFn: checkForUpdate,
    // The sidebar owns polling. Opening the profile menu checks the same query immediately.
    refetchInterval: banner ? false : 60_000,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
    networkMode: "always",
    retry: false,
  });

  useEffect(() => {
    if (banner) return;
    // React Query observes visibility changes, but a visible window can regain focus
    // without switching tabs. Restoring from the back/forward cache also skips mount.
    function check() { void refetch({ cancelRefetch: false }); }
    function restore(event: PageTransitionEvent) { if (event.persisted) check(); }
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", restore);
    };
  }, [banner, refetch]);

  async function update() {
    setNotice("");
    setUpdating(true);
    // A phone may have gone offline, or the release may have rolled back.
    const latest = await refetch({ cancelRefetch: false });
    setUpdating(false);
    if (latest.isError) return setNotice("Couldn’t reach Bindu. Check your connection and try again.");
    if (!latest.data) return;
    // The chat can still hold a draft behind the mobile bot list.
    if (document.querySelector('form[data-unsent="true"]')) {
      return setNotice("Send or clear your unfinished message or answer before updating.");
    }
    window.location.reload();
  }

  if (!available) return null;
  if (banner) return <>
    <DropdownMenuItem disabled={updating} aria-busy={updating}
      className="min-h-11 cursor-pointer justify-between rounded-xl bg-(--sun)/20 px-2.5 text-[13px] font-medium whitespace-nowrap focus:bg-(--sun)/35 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      onSelect={event => { event.preventDefault(); void update(); }}>
      New update available
      <span className="min-w-15 rounded-full bg-(--sun) px-2 py-1 text-center text-xs text-black!">{updating ? "Wait…" : "Update"}</span>
    </DropdownMenuItem>
    {notice && <p role="alert" className="px-2.5 py-2 text-sm">{notice}</p>}
  </>;
  return <>
    <Button aria-label="Update Bindu" title="Update Bindu" size="icon-lg" disabled={updating}
      className="size-11 rounded-full bg-(--sun) text-black hover:bg-(--sun) hover:brightness-95 md:size-10"
      onClick={() => void update()}>
      <PenIcon name="update" className="size-[22px]" />
    </Button>
    {notice && <Dialog open onOpenChange={() => setNotice("")}>
      <DialogContent className="rounded-3xl p-6">
        <DialogHeader>
          <DialogTitle>Update Bindu</DialogTitle>
          <DialogDescription>{notice}</DialogDescription>
        </DialogHeader>
        <Button className="h-11 rounded-full" onClick={() => setNotice("")}>Got it</Button>
      </DialogContent>
    </Dialog>}
  </>;
}
