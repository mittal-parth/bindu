"use client";
/** The list of keyboard shortcuts, opened with ⌘/ or from General settings. */
import { Fragment } from "react";
import { comboKeys, composerKeys, shortcuts, useApple, useRequireModifier, type Combo } from "@/lib/shortcuts";
import { PenUnderline } from "./bindu-art";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";

function Keys({ combo, apple }: { combo: Combo; apple: boolean }) {
  return <span className="flex gap-1">
    {comboKeys(combo, apple).map(key => <kbd key={key} className="inline-flex h-6 min-w-6 items-center justify-center rounded-md border bg-muted px-1.5 font-sans text-xs font-medium text-foreground">{key}</kbd>)}
  </span>;
}

function Row({ label, combos, apple }: { label: string; combos: Combo[]; apple: boolean }) {
  return <li className="flex min-h-9 items-center justify-between gap-4 text-sm">
    <span>{label}</span>
    <span className="flex flex-wrap items-center justify-end gap-1.5 text-xs text-muted-foreground">
      {combos.map((combo, index) => <Fragment key={index}>{index > 0 && "or"}<Keys combo={combo} apple={apple} /></Fragment>)}
    </span>
  </li>;
}

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const apple = useApple();
  const required = useRequireModifier();
  // Alternate keys for the same action share one row.
  const rows = (group: "General" | "Chat") => {
    const byLabel = new Map<string, Combo[]>();
    for (const item of shortcuts) if (item.group === group) byLabel.set(item.label, [...byLabel.get(item.label) ?? [], item.combo]);
    return [...byLabel].map(([label, combos]) => <Row key={label} label={label} combos={combos} apple={apple} />);
  };
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto rounded-3xl sm:max-w-md sm:p-6">
      <DialogHeader className="text-left">
        <DialogTitle className="mb-1 text-lg">Keyboard <PenUnderline>shortcuts</PenUnderline></DialogTitle>
        <DialogDescription>Shortcuts work when a keyboard is connected.</DialogDescription>
      </DialogHeader>
      <section aria-labelledby="shortcuts-general">
        <h3 id="shortcuts-general" className="mb-1 text-xs font-medium text-muted-foreground uppercase">General</h3>
        <ul>{rows("General")}</ul>
      </section>
      <section aria-labelledby="shortcuts-chat">
        <h3 id="shortcuts-chat" className="mb-1 text-xs font-medium text-muted-foreground uppercase">Chat</h3>
        <ul>
          {composerKeys(required).map(item => <Row key={item.label} label={item.label} combos={item.combos} apple={apple} />)}
          {rows("Chat")}
        </ul>
      </section>
    </DialogContent>
  </Dialog>;
}
