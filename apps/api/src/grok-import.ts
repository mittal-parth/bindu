/** Read Grok Bot exports pasted by the user and turn them into a preview of Bindu bots, paused schedules
 * and shared memory lines. Nothing is created here; the actor applies a selection the user approved.
 */
import { CronExpressionParser } from "cron-parser";
import { grokExportFormat, type GrokImportBot, type GrokImportPreview, type GrokImportSchedule } from "@bindu/contracts/grok";
import { cleanLine, redact } from "./memory.js";
import { validateTimezone } from "./state.js";

export const grokLimits = { text: 2_000_000, name: 120, instructions: 20_000, schedules: 50, prompt: 20_000 } as const;

export class GrokImportError extends Error {}

type RawBot = {
  name?: unknown; title?: unknown; instructions?: unknown; memories?: unknown; user_facts?: unknown; handover?: unknown;
  skills?: unknown; routines?: unknown; apps?: unknown;
};

const text = (value: unknown) => typeof value === "string" ? redact(value.trim()) : "";
const list = <T = unknown>(value: unknown) => Array.isArray(value) ? value as T[] : [];
const strings = (value: unknown) => list(value).map(text).filter(Boolean);

/** Keys that hold credentials. An export that carries one is refused whole rather than partly trusted. */
const secretKey = /^(password|passwd|api[_-]?key|apikey|secret|client[_-]?secret|token|access[_-]?token|refresh[_-]?token|cookie|private[_-]?key|webhook[_-]?secret)$/i;
function hasSecret(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasSecret);
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, item]) => (secretKey.test(key) && typeof item === "string" && item.trim() !== "") || hasSecret(item));
}

/** Find export documents in pasted replies: fenced JSON blocks first, then bare objects that open like an export. */
export function exportDocuments(input: string) {
  if (input.length > grokLimits.text) throw new GrokImportError("That's too much text at once. Paste fewer replies and import the rest afterwards.");
  const source = input.replace(/[“”]/g, "\"");
  const fenced = [...source.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)].map(match => match[1]);
  const candidates = fenced.length ? fenced : bareObjects(source);
  const documents: {bots: RawBot[]}[] = [];
  let broken = 0;
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate) as {format?: unknown; version?: unknown; bots?: unknown};
      if (!value || typeof value !== "object" || !Array.isArray(value.bots)) continue;
      if (value.format !== undefined && value.format !== grokExportFormat) continue;
      if (hasSecret(value)) throw new GrokImportError("This export includes passwords or keys. Ask the Grok Bot to leave secrets out, then paste its new reply.");
      documents.push({bots: value.bots as RawBot[]});
    } catch (error) {
      if (error instanceof GrokImportError) throw error;
      broken++;
    }
  }
  if (!documents.length) {
    throw new GrokImportError(broken
      ? "The reply looks cut off or isn't valid JSON. Ask the Grok Bot to send the whole export again in one code block."
      : "That doesn't look like a Grok Bot export. Send the Grok Bot the message above and paste its whole reply.");
  }
  return documents;
}

/** Balanced {…} spans that start like an export, so prose with braces is ignored. */
function bareObjects(source: string) {
  const found: string[] = [];
  for (let start = source.indexOf("{"); start >= 0 && found.length < 50; start = source.indexOf("{", start + 1)) {
    if (!/^\{\s*"(format|version|bots)"/.test(source.slice(start, start + 40))) continue;
    let depth = 0, quoted = false, escaped = false;
    for (let i = start; i < source.length; i++) {
      const char = source[i];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === "\"") quoted = false;
        continue;
      }
      if (char === "\"") quoted = true;
      else if (char === "{") depth++;
      else if (char === "}" && --depth === 0) { found.push(source.slice(start, i + 1)); start = i; break; }
    }
    if (depth > 0) { found.push(source.slice(start)); break; }
  }
  return found;
}

type Merged = { name: string; title: string; instructions: string; memories: string[]; facts: string[]; handover: string;
  skills: {name: string; description: string; instructions: string}[]; routines: Record<string, unknown>[]; apps: string[] };

/** A long export may arrive in parts with the same bot name. Join them in the order they were pasted. */
function mergeBots(documents: {bots: RawBot[]}[]) {
  const byName = new Map<string, Merged>();
  for (const raw of documents.flatMap(document => document.bots)) {
    const name = text(raw?.name).slice(0, grokLimits.name);
    if (!name) continue;
    const bot = byName.get(name.toLowerCase()) ?? { name, title: "", instructions: "", memories: [], facts: [], handover: "", skills: [], routines: [], apps: [] };
    bot.title ||= text(raw.title);
    bot.instructions ||= text(raw.instructions);
    bot.handover ||= text(raw.handover);
    bot.memories.push(...strings(raw.memories));
    bot.facts.push(...strings(raw.user_facts));
    for (const skill of list<Record<string, unknown>>(raw.skills)) {
      const entry = { name: text(skill?.name), description: text(skill?.description), instructions: text(skill?.instructions) };
      if (entry.name && entry.instructions && !bot.skills.some(existing => existing.name === entry.name)) bot.skills.push(entry);
    }
    bot.routines.push(...list<Record<string, unknown>>(raw.routines).filter(item => item && typeof item === "object"));
    bot.apps.push(...list<Record<string, unknown>>(raw.apps).map(app => text(app?.name)).filter(Boolean));
    byName.set(name.toLowerCase(), bot);
  }
  return [...byName.values()];
}

/** Fit Grok's role, skills, notes and handover into one Bindu instructions field, dropping the least important parts first. */
function composeInstructions(bot: Merged, notes: string[]) {
  const role = [bot.title && `Role: ${bot.title}`, bot.instructions].filter(Boolean).join("\n\n");
  const parts = [
    { label: "skills", text: bot.skills.length ? "Skills carried over from Grok Bot. Follow the matching one when it applies.\n\n" +
      bot.skills.map(skill => `${skill.name}${skill.description ? ` (use when: ${skill.description})` : ""}\n${skill.instructions}`).join("\n\n") : "" },
    { label: "work notes", text: bot.memories.length ? "Notes carried over from Grok Bot:\n" + bot.memories.map(line => "- " + line).join("\n") : "" },
    { label: "handover note", text: bot.handover ? "Handover from Grok Bot:\n" + bot.handover : "" },
  ].filter(part => part.text);
  let result = role.slice(0, grokLimits.instructions);
  if (role.length > grokLimits.instructions) notes.push("Instructions were shortened to fit Bindu's 20,000-character limit.");
  for (const part of parts) {
    const next = result ? result + "\n\n" + part.text : part.text;
    if (next.length <= grokLimits.instructions) result = next;
    else notes.push(`Left out the ${part.label}, which didn't fit in Bindu's 20,000-character instructions.`);
  }
  return result;
}

const validCron = (cron: string) => {
  try { return cron.split(/\s+/).length === 5 && Boolean(CronExpressionParser.parse(cron)); } catch { return false; }
};
const validZone = (zone: string) => { try { validateTimezone(zone); return true; } catch { return false; } };

/** Only scheduled routines with a readable cron and time zone become Bindu schedules, always created paused. */
function routinesFor(bot: Merged, notes: string[], fallbackZone?: string) {
  const schedules: GrokImportSchedule[] = [];
  for (const routine of bot.routines) {
    const name = text(routine.name) || "Untitled routine";
    const prompt = text(routine.instruction) || text(routine.prompt);
    const trigger = text(routine.trigger).toLowerCase();
    const cron = text(routine.schedule_cron) || text(routine.cron);
    const timezone = text(routine.timezone) || fallbackZone || "";
    if (trigger && trigger !== "schedule" && !cron) notes.push(`"${name}" runs on ${trigger} events, which Bindu can't do yet.`);
    else if (!prompt) notes.push(`"${name}" had no instruction to run.`);
    else if (!validCron(cron) || !validZone(timezone)) notes.push(`"${name}" had no readable schedule. Ask this bot to set it up again.`);
    else if (schedules.length >= grokLimits.schedules) notes.push(`"${name}" was skipped: a bot can have ${grokLimits.schedules} schedules.`);
    else schedules.push({ name, prompt: prompt.slice(0, grokLimits.prompt), cron, timezone });
  }
  return schedules;
}

/** Build what the user reviews. Existing bots and memory are used to mark duplicates and skip known facts. */
export function grokPreview(input: string, existing: {bots: {name: string; instructions: string}[]; memory: string}, fallbackZone?: string): GrokImportPreview {
  const bots: GrokImportBot[] = [];
  const memory: string[] = [];
  const known = existing.memory.toLowerCase();
  const taken = new Set(existing.bots.map(bot => bot.name.toLowerCase()));
  for (const merged of mergeBots(exportDocuments(input))) {
    const notes: string[] = [];
    const instructions = composeInstructions(merged, notes);
    const schedules = routinesFor(merged, notes, fallbackZone);
    if (merged.apps.length) notes.push(`Reconnect ${[...new Set(merged.apps)].join(", ")} from Apps if this bot needs ${merged.apps.length > 1 ? "them" : "it"}.`);
    const duplicate = existing.bots.some(bot => bot.name.toLowerCase() === merged.name.toLowerCase() && bot.instructions === instructions);
    let name = merged.name;
    // Keep a distinct name when an unrelated bot already uses this one.
    for (let n = 2; !duplicate && taken.has(name.toLowerCase()); n++) name = `${merged.name.slice(0, grokLimits.name - 4)} ${n}`;
    taken.add(name.toLowerCase());
    bots.push({ name, instructions, schedules, notes, duplicate });
    for (const fact of merged.facts) {
      const cleaned = cleanLine(fact);
      if ("line" in cleaned && !known.includes(cleaned.line.toLowerCase()) && !memory.some(line => line.toLowerCase() === cleaned.line.toLowerCase())) memory.push(cleaned.line);
    }
  }
  if (!bots.length) throw new GrokImportError("The export had no bots with a name. Ask the Grok Bot to send it again.");
  return { bots, memory };
}
