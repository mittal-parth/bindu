/**
 * Desktop keyboard shortcuts, kept close to ChatGPT, Claude, Discord and Slack
 * so people can reuse habits. One table drives matching, hints and the help dialog.
 */
import { useSyncExternalStore } from "react";

/** A key plus modifiers. `mod` is ⌘ on Apple platforms and Ctrl elsewhere. */
export type Combo = { key: string; mod?: boolean; shift?: boolean; alt?: boolean };

export type ShortcutId =
  | "search" | "newBot" | "newBotAlt" | "focusInput" | "previousBot" | "nextBot"
  | "copyReply" | "attach" | "schedules" | "theme" | "settings" | "help";

export type Shortcut = { id: ShortcutId; label: string; group: "General" | "Chat"; combo: Combo };

export const shortcuts: Shortcut[] = [
  { id: "search", label: "Search bots", group: "General", combo: { key: "k", mod: true } },
  // Chrome and Safari keep ⌘N for a new window in a normal tab, so ⌘⇧O (ChatGPT's key) always works too.
  { id: "newBot", label: "New bot", group: "General", combo: { key: "n", mod: true } },
  { id: "newBotAlt", label: "New bot", group: "General", combo: { key: "o", mod: true, shift: true } },
  { id: "previousBot", label: "Previous bot", group: "General", combo: { key: "ArrowUp", alt: true } },
  { id: "nextBot", label: "Next bot", group: "General", combo: { key: "ArrowDown", alt: true } },
  { id: "theme", label: "Switch theme", group: "General", combo: { key: "l", mod: true, shift: true } },
  { id: "settings", label: "Open settings", group: "General", combo: { key: ",", mod: true } },
  { id: "help", label: "Show keyboard shortcuts", group: "General", combo: { key: "/", mod: true } },
  { id: "focusInput", label: "Focus message box", group: "Chat", combo: { key: "Escape", shift: true } },
  { id: "attach", label: "Attach images", group: "Chat", combo: { key: "u", mod: true } },
  { id: "copyReply", label: "Copy last reply", group: "Chat", combo: { key: "c", mod: true, shift: true } },
  { id: "schedules", label: "Open schedules and screen", group: "Chat", combo: { key: ".", mod: true } },
];

/** Composer keys. They are handled by the message box itself, so they only appear in the help list. */
export const composerKeys: { label: string; combos: Combo[] }[] = [
  { label: "Send message", combos: [{ key: "Enter" }, { key: "Enter", mod: true }] },
  { label: "New line", combos: [{ key: "Enter", shift: true }] },
  { label: "Cancel reply or dictation", combos: [{ key: "Escape" }] },
];

export function comboFor(id: ShortcutId): Combo {
  return shortcuts.find(item => item.id === id)!.combo;
}

/** Apple keyboards use ⌘ where other platforms use Ctrl. */
export function isApple(platform = typeof navigator === "undefined" ? "" : navigator.platform || navigator.userAgent): boolean {
  return /Mac|iPhone|iPad|iPod/i.test(platform);
}

type KeyEventLike = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">;

/** Match exactly, so ⌘⇧K never fires ⌘K and Ctrl on a Mac never stands in for ⌘. */
export function matches(event: KeyEventLike, combo: Combo, apple: boolean): boolean {
  const mod = apple ? event.metaKey : event.ctrlKey;
  const other = apple ? event.ctrlKey : event.metaKey;
  if (mod !== !!combo.mod || other || event.shiftKey !== !!combo.shift || event.altKey !== !!combo.alt) return false;
  return event.key.toLowerCase() === combo.key.toLowerCase();
}

const keyNames: Record<string, [apple: string, other: string]> = {
  Escape: ["Esc", "Esc"], Enter: ["Return", "Enter"], ArrowUp: ["↑", "↑"], ArrowDown: ["↓", "↓"],
};

/** The keys as separate caps, for example ["⌘", "K"] or ["Ctrl", "K"]. */
export function comboKeys(combo: Combo, apple: boolean): string[] {
  const keys: string[] = [];
  if (combo.mod) keys.push(apple ? "⌘" : "Ctrl");
  if (combo.alt) keys.push(apple ? "⌥" : "Alt");
  if (combo.shift) keys.push(apple ? "⇧" : "Shift");
  const name = keyNames[combo.key];
  keys.push(name ? name[apple ? 0 : 1] : combo.key.length === 1 ? combo.key.toUpperCase() : combo.key);
  return keys;
}

/** A compact hint for tooltips: "⌘K" on Apple platforms, "Ctrl+K" elsewhere. */
export function formatCombo(combo: Combo, apple: boolean): string {
  return comboKeys(combo, apple).join(apple ? "" : "+");
}

/** The aria-keyshortcuts value. Both platform spellings are listed because the attribute is static. */
export function ariaKeys(combo: Combo): string {
  const key = combo.key.length === 1 ? combo.key.toUpperCase() : combo.key;
  const rest = [combo.alt && "Alt", combo.shift && "Shift", key].filter(Boolean).join("+");
  return combo.mod ? `Meta+${rest} Control+${rest}` : rest;
}

const noSubscribe = () => () => {};

/** Platform for hints. The server renders the non-Apple spelling, then hydration corrects it. */
export function useApple(): boolean {
  return useSyncExternalStore(noSubscribe, () => isApple(), () => false);
}

/** Whether the event started in a field where plain keys type text. */
export function inTextField(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || !!target.closest("input, textarea, select"));
}

/** Whether a modal dialog other than the one named is open, in which case page shortcuts stay quiet. */
export function modalOpen(): boolean {
  return !!document.querySelector("[role=dialog][data-state=open]");
}

/** Run actions from a handler map. An action that returns false leaves the key to the browser. */
export function runShortcut(handlers: Partial<Record<ShortcutId, (event: KeyboardEvent) => boolean | void>>, id: ShortcutId, event: KeyboardEvent): boolean {
  const action = handlers[id];
  return !!action && action(event) !== false;
}

/**
 * Listen for the listed shortcuts on the window and return the cleanup.
 * Call it from an effect with a `useEffectEvent` handler, which returns whether it used the key.
 */
export function listenForShortcuts(handle: (id: ShortcutId, event: KeyboardEvent) => boolean): () => void {
  const apple = isApple();
  function onKeyDown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.repeat) return;
    const shortcut = shortcuts.find(item => matches(event, item.combo, apple));
    if (shortcut && handle(shortcut.id, event)) event.preventDefault();
  }
  window.addEventListener("keydown", onKeyDown);
  return () => window.removeEventListener("keydown", onKeyDown);
}
