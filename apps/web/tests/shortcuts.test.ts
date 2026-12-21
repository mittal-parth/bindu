import assert from "node:assert/strict";
import { test } from "node:test";
import { ariaKeys, comboFor, formatCombo, isApple, matches, runShortcut, shortcuts } from "../src/lib/shortcuts";

const key = (key: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "shiftKey" | "altKey", boolean>> = {}) =>
  ({ key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods });

test("use ⌘ on Apple platforms and Ctrl elsewhere", () => {
  assert.ok(isApple("MacIntel"));
  assert.ok(isApple("iPad"));
  assert.ok(!isApple("Win32"));
  const search = comboFor("search");
  assert.ok(matches(key("k", { metaKey: true }), search, true));
  assert.ok(!matches(key("k", { ctrlKey: true }), search, true));
  assert.ok(matches(key("k", { ctrlKey: true }), search, false));
  assert.ok(!matches(key("k", { metaKey: true }), search, false));
});

test("require exact modifiers so neighbouring shortcuts never overlap", () => {
  assert.ok(!matches(key("K", { metaKey: true, shiftKey: true }), comboFor("search"), true));
  assert.ok(matches(key("C", { metaKey: true, shiftKey: true }), comboFor("copyReply"), true));
  assert.ok(!matches(key("c", { metaKey: true }), comboFor("copyReply"), true));
  assert.ok(matches(key("ArrowUp", { altKey: true }), comboFor("previousBot"), false));
  assert.ok(matches(key("Escape", { shiftKey: true }), comboFor("focusInput"), true));
  assert.ok(!matches(key("Escape"), comboFor("focusInput"), true));
});

test("give every shortcut its own keys", () => {
  const seen = new Set(shortcuts.map(item => JSON.stringify(item.combo)));
  assert.equal(seen.size, shortcuts.length);
});

test("format hints and accessible names for each platform", () => {
  assert.equal(formatCombo(comboFor("search"), true), "⌘K");
  assert.equal(formatCombo(comboFor("search"), false), "Ctrl+K");
  assert.equal(formatCombo(comboFor("newBotAlt"), true), "⌘⇧O");
  assert.equal(formatCombo(comboFor("focusInput"), false), "Shift+Esc");
  assert.equal(ariaKeys(comboFor("search")), "Meta+K Control+K");
  assert.equal(ariaKeys(comboFor("previousBot")), "Alt+ArrowUp");
});

test("leave the key to the browser when an action does not apply", () => {
  const event = {} as KeyboardEvent;
  assert.ok(runShortcut({ search: () => {} }, "search", event));
  assert.ok(!runShortcut({ search: () => false }, "search", event));
  assert.ok(!runShortcut({}, "search", event));
});
