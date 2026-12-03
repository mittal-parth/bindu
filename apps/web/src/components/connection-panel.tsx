"use client";
/** A connection broker card in the conversation; no provider credentials reach the UI. */
import { useEffect, useState } from "react";
import type { Connection } from "@bindu/contracts";
import { Link2, XIcon } from "lucide-react";
import { type ApiClient, message, post } from "@/lib/api";
import { Button } from "./ui/button";

function secureConnectLink(link?: string) {
  if (!link) return undefined;
  try { const url = new URL(link); return url.protocol === "https:" ? url.href : undefined; } catch { return undefined; }
}
export function ConnectionPanel({ api, fixture, onClose }: { api: ApiClient; fixture: boolean; onClose: () => void }) {
  const [rows, setRows] = useState<Connection[]>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<{ subject: string; body: string }[]>();
  useEffect(() => {
    const controller = new AbortController();
    void api.json<Connection[]>("/connections", { signal: controller.signal }).then(setRows, (cause) => { if (!controller.signal.aborted) setError(message(cause)); });
    return () => controller.abort();
  }, [api]);
  async function connect() {
    setBusy(true); setError(undefined);
    try {
      const connected = await api.json<Connection>("/connections/connect", post());
      setRows([connected]);
    } catch (cause) { setError(message(cause)); }
    finally { setBusy(false); }
  }
  async function refresh() {
    setBusy(true); setError(undefined);
    try { setRows(await api.json<Connection[]>("/connections")); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(false); }
  }
  async function disconnect(connection: Connection) {
    setBusy(true); setError(undefined); setMessages(undefined);
    try {
      const disconnected = await api.json<Connection>(`/connections/${encodeURIComponent(connection.id)}/revoke`, post());
      setRows([disconnected]);
    } catch (cause) { setError(message(cause)); }
    finally { setBusy(false); }
  }
  async function read(connection: Connection) {
    setBusy(true); setError(undefined); setMessages(undefined);
    try { const response = await api.json<{ messages: { subject: string; body: string }[] }>(`/connections/${encodeURIComponent(connection.id)}/read`); setMessages(response.messages); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(false); }
  }
  return <section aria-label="Connected accounts" className="mb-2 space-y-3 rounded-xl border bg-card p-3 text-sm">
    <div className="flex items-center gap-2"><Link2 className="size-4" /><h3 className="font-semibold">Connected accounts</h3><Button className="ml-auto" aria-label="Close connections" size="icon-xs" variant="ghost" onClick={onClose}><XIcon /></Button></div>
    <p className="text-xs text-muted-foreground">Connections belong to your account and are shared by your bots.</p>
    {rows?.map((connection) => <div key={connection.id} className="flex flex-wrap items-center gap-2 rounded-lg border p-2"><span className="flex-1">{connection.app === "fixture-inbox" ? "Demo inbox" : "Gmail"} <span className="text-xs text-muted-foreground">· {connection.status}</span></span>
      {secureConnectLink(connection.connectLink) && <a className="underline" href={secureConnectLink(connection.connectLink)} target="_blank" rel="noopener noreferrer">Authorize Gmail</a>}
      {connection.status === "pending" && <Button variant="outline" disabled={busy} onClick={() => void refresh()}>Check connection</Button>}
      {connection.status === "connected" && <Button variant="outline" disabled={busy} onClick={() => void read(connection)}>Read inbox</Button>}
      {connection.status === "connected" && !fixture && <Button variant="ghost" disabled={busy} onClick={() => void disconnect(connection)}>Disconnect</Button>}
      {connection.status === "revoked" && <p className="w-full text-xs text-muted-foreground">Reconnect to continue.</p>}
    </div>)}
    {(fixture || rows?.every((item) => item.status === "revoked")) && <Button variant="outline" disabled={busy} onClick={() => void connect()}>{fixture ? "Connect demo inbox" : "Connect Gmail"}</Button>}
    {messages?.map((item, index) => <div key={index} className="rounded-lg bg-muted p-2"><p className="font-medium">{item.subject}</p><p className="text-xs text-muted-foreground whitespace-pre-wrap">{item.body}</p></div>)}
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </section>;
}
