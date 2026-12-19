"use client";

/** Offer a fresh page only when the deployed web build differs from this window. */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { PenIcon } from "./bindu-art";
import { Button } from "./ui/button";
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

export function UpdateButton() {
  const [notice, setNotice] = useState("");
  const [updating, setUpdating] = useState(false);
  const { data: available, refetch } = useQuery({
    queryKey: ["web-version"],
    queryFn: checkForUpdate,
    refetchInterval: 15 * 60_000,
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
    networkMode: "always",
    retry: false,
  });

  async function update() {
    setUpdating(true);
    // A phone may have gone offline, or the release may have rolled back.
    const latest = await refetch();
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
