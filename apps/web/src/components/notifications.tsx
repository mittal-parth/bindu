"use client";
/** Notification permission and subscriptions belong to this browser installation. */
import { useEffect, useState } from "react";
import { Bell, BellOff, EllipsisVertical, Share, SquarePlus, MonitorDown, AppWindow, Dock, File, Smartphone, type LucideIcon } from "lucide-react";
import { type ApiClient, post } from "@/lib/api";
import { Button } from "./ui/button";

async function registration() {
  await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
  return navigator.serviceWorker.ready;
}

/** WebKit can stall on a push lookup before the user has allowed notifications. */
async function activeSubscription(worker?: ServiceWorkerRegistration) {
  if (!worker || !("Notification" in window) || Notification.permission !== "granted") return null;
  return worker.pushManager?.getSubscription();
}

async function belongsToAccount(api: ApiClient, subscription: PushSubscription) {
  const result = await api.json<{ subscribed: boolean }>("/push/status", post({ endpoint: subscription.endpoint }));
  return result.subscribed;
}

/** A shared browser must never carry a previous account's subscription into another session. */
export async function prepareApp(api: ApiClient) {
  if (!("serviceWorker" in navigator)) return;
  const worker = await registration();
  const subscription = await activeSubscription(worker);
  if (subscription && !await belongsToAccount(api, subscription)) await subscription.unsubscribe();
}

export async function disablePush(api: ApiClient) {
  const worker = await navigator.serviceWorker?.getRegistration();
  const subscription = await activeSubscription(worker);
  if (!subscription) return;
  // Invalidate the local endpoint even if sign-out happens during an API outage.
  await subscription.unsubscribe();
  await api.request("/push", {
    method: "DELETE", body: JSON.stringify({ endpoint: subscription.endpoint }), signal: AbortSignal.timeout(5000),
  });
}

type Settings = { worker: ServiceWorkerRegistration; key: string; enabled: boolean };

/** Installed iOS apps can report standalone through the legacy navigator flag. */
export function installedApp() {
  return matchMedia("(display-mode: standalone)").matches ||
    ("standalone" in navigator && navigator.standalone === true);
}

/** Match the browser menu names, with the Home Screen prerequisite on iOS. */
function installGuide() {
  if (installedApp()) return null;
  const ua = navigator.userAgent;
  if (/iP(hone|ad|od)/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) {
    return { required: true, steps: [
      { icon: Share, label: "Tap Share in your browser" },
      { icon: SquarePlus, label: "Add to Home Screen", hint: "Leave “Open as Web App” on if shown, then tap Add." },
      { icon: Bell, label: "Open Bindu from its icon", hint: "Turn on alerts there to hear when a bot needs you." },
    ] };
  }
  if (/Android/.test(ua)) return { title: "Install Bindu on Android", steps: [
    { icon: EllipsisVertical, label: "Open the Chrome menu" },
    { icon: Smartphone, label: "Add to Home screen", hint: "Choose Install, then confirm." },
  ] };
  if (/Macintosh/.test(ua) && /Safari/.test(ua) && !/Chrome|Firefox/.test(ua)) {
    return { title: "Keep Bindu in your Dock", steps: [
      { icon: File, label: "Open the File menu in Safari" },
      { icon: Dock, label: "Choose Add to Dock", hint: "Click Add to save Bindu alongside your apps." },
    ] };
  }
  return { title: "Install Bindu on your computer", steps: [
    { icon: MonitorDown, label: "Click the install icon", hint: "Look in the address bar in Chrome or Edge." },
    { icon: AppWindow, label: "Choose Install", hint: "Bindu opens in its own window." },
  ] };
}

function InstallSteps({ steps }: { steps: { icon: LucideIcon; label: string; hint?: string }[] }) {
  return <ol className="install-steps grid gap-5 text-left text-sm" aria-label="Installation steps">
    {steps.map(({icon: Icon, label, hint}) => <li key={label} className="flex items-center gap-4">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted"><Icon aria-hidden size={19} /></span>
      <div><strong className="font-semibold">{label}</strong>
        {hint && <p className="mt-1 text-pretty text-muted-foreground">{hint}</p>}
      </div>
    </li>)}
  </ol>;
}

async function settings(api: ApiClient): Promise<Settings | string> {
  if (!("serviceWorker" in navigator && "PushManager" in window && "Notification" in window)) {
    return "This browser doesn’t support push notifications here. Try a supported browser over HTTPS.";
  }
  if (Notification.permission === "denied") return blocked;
  const { publicKey } = await api.json<{ publicKey: string | null }>("/push");
  if (!publicKey) return "Notifications aren’t available yet. Check back later in Settings.";
  const worker = await registration();
  const subscription = await activeSubscription(worker);
  const key = subscription?.options.applicationServerKey;
  const matches = key && btoa(String.fromCharCode(...new Uint8Array(key)))
    .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "") === publicKey;
  if (subscription && !matches) await disablePush(api);
  return { worker, key: publicKey, enabled: !!(subscription && matches && await belongsToAccount(api, subscription)) };
}

const blocked = "Notifications are blocked. Allow notifications for Bindu in your browser or device settings, then try again in Settings.";

export function NotificationsPanel({ api, busy, setBusy, welcome = false }: { api: ApiClient; welcome?: boolean; busy: boolean; setBusy(value: boolean): void }) {
  const [guide] = useState(installGuide);
  const [state, setState] = useState<Settings | string>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (guide?.required) return;
    let live = true;
    void settings(api).then(value => { if (live) setState(value); }, () => {
      if (live) setState("Couldn’t check notifications. Try again in Settings.");
    });
    return () => { live = false; };
  }, [api, guide]);

  async function toggle(current: Settings) {
    setBusy(true);
    setError(undefined);
    try {
      if (current.enabled) {
        await disablePush(api);
      } else {
        const permission = await Notification.requestPermission();
        if (permission === "denied") return setState(blocked);
        if (permission !== "granted") return setError("Choose Allow to receive notifications.");
        const subscription = await current.worker.pushManager.subscribe({
          userVisibleOnly: true, applicationServerKey: current.key,
        });
        try {
          await api.request("/push", post(subscription.toJSON()));
        } catch (cause) {
          await subscription.unsubscribe();
          throw cause;
        }
      }
      setState({ ...current, enabled: !current.enabled });
    } catch {
      setError("Couldn’t update notifications. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  const instructions = guide && <InstallSteps steps={guide.steps} />;
  if (guide?.required) return instructions;

  return <div className="grid gap-4">
    {guide && (welcome ? instructions : <details>
      <summary className="cursor-pointer text-sm font-medium">{guide.title}</summary>
      <div className="mt-4">{instructions}</div>
    </details>)}
    {(!welcome || !guide && typeof state === "object" && !state.enabled) &&
      <p className="text-pretty text-sm text-muted-foreground">Get alerts when a bot finishes a task, needs your input or runs into a problem.</p>}
    {typeof state === "object" ? <>
      {(!welcome || state.enabled) && <div className="flex items-center gap-3 rounded-2xl bg-muted/60 p-4 text-left text-sm">
        {state.enabled ? <Bell className="size-5 shrink-0" /> : <BellOff className="size-5 shrink-0" />}
        <div><p role="status" className="font-medium">{state.enabled ? "Enabled" : "Disabled"} on this device</p>
          <p className="text-muted-foreground">Message content stays private.</p>
        </div>
      </div>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {(!welcome || !state.enabled) && <Button className="h-11 rounded-full" disabled={busy} variant={state.enabled || welcome ? "outline" : "default"}
        onClick={() => void toggle(state)}>{welcome && <Bell />}{busy ? "Updating…" : state.enabled ? "Turn off notifications" : "Turn on notifications"}</Button>}
    </> : <p role="status" className="rounded-2xl bg-muted/60 p-4 text-sm">{state ?? "Checking this device…"}</p>}
  </div>;
}
