/** Normalize a pasted roster before the owner actor creates anything. */
import { assistantExportFormat, type AssistantImportBot, type AssistantImportSchedule } from "@bindu/contracts/grok";
import { cleanLine, redact } from "./memory.js";
import { scheduleInput } from "./schedules.js";

export const importLimits = { text: 2_000_000, name: 120, instructions: 20_000, bots: 50, schedules: 50, facts: 100 } as const;

export class AssistantImportError extends Error {}

type RawBot = {
  name?: unknown; title?: unknown; instructions?: unknown; memories?: unknown; user_facts?: unknown; handover?: unknown;
  skills?: unknown; routines?: unknown; schedules?: unknown; apps?: unknown;
};

const text = (value: unknown) => typeof value === "string" ? redact(value.trim()) : "";
const list = <T = unknown>(value: unknown) => Array.isArray(value) ? value as T[] : [];
const strings = (value: unknown) => typeof value === "string"
  ? value.split("\n").map(text).filter(Boolean) : list(value).map(text).filter(Boolean);

type ExportDocument = { bots: RawBot[]; facts: string[]; schedules: Record<string, unknown>[] };

/** Keys that hold credentials. An export that carries one is refused whole rather than partly trusted. */
const secretKey = /^(password|passwd|api[_-]?key|apikey|secret|client[_-]?secret|token|access[_-]?token|refresh[_-]?token|cookie|private[_-]?key|webhook[_-]?secret)$/i;
function hasSecret(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasSecret);
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, item]) => (secretKey.test(key) && typeof item === "string" && item.trim() !== "") || hasSecret(item));
}

/** Some assistants respond to a partial export with a headed list of memories.
 * Only read bullets under an explicit memory heading, never arbitrary chat prose.
 */
function memoryBullets(input: string) {
  let reading = false;
  const facts: string[] = [];
  for (const line of input.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const bullet = /^[-*•]\s+(.+)$/.exec(trimmed);
    if (reading && bullet) facts.push(bullet[1]);
    else reading = /^(?:#+\s*)?(?:saved memories|memories|user facts|preferences):?$/i.test(trimmed.replaceAll("**", ""));
  }
  return facts;
}

/** Find export documents in pasted replies: fenced JSON blocks first, then bare objects that open like an export. */
export function exportDocuments(input: string) {
  if (input.length > importLimits.text) throw new AssistantImportError("That's too much text at once. Paste fewer replies and import the rest afterwards.");
  const fenced = [...input.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/gi)].map(match => match[1]);
  const candidates = fenced.length ? fenced : bareObjects(input);
  const documents: ExportDocument[] = [];
  let broken = 0;
  for (const candidate of candidates) {
    try {
      let value: Record<string, unknown>;
      // Keep typographic quotes inside valid JSON strings intact.
      try { value = JSON.parse(candidate); }
      catch { value = JSON.parse(candidate.replace(/[“”]/g, '"')); }
      if (!value || typeof value !== "object") continue;
      if (value.format !== undefined && value.format !== assistantExportFormat && value.format !== "grok-bot-export") continue;
      if (hasSecret(value)) throw new AssistantImportError("This export includes passwords or keys. Ask your assistant to leave secrets out and try again.");
      // A single assistant may return its own setup directly instead of a roster.
      const single = !Array.isArray(value.bots) && typeof value.name === "string" &&
        ("instructions" in value || "routines" in value || "schedules" in value || "skills" in value);
      const bots = single ? [value as RawBot] : list<RawBot>(value.bots);
      const facts = single ? [] : strings(value.user_facts ?? value.memories ?? value.memory);
      const schedules = single ? [] : list<Record<string, unknown>>(value.schedules ?? value.routines);
      if (bots.length || facts.length || schedules.length || value.format || Array.isArray(value.bots)) {
        documents.push({bots, facts, schedules});
      }
    } catch (error) {
      if (error instanceof AssistantImportError) throw error;
      broken++;
    }
  }
  if (!documents.length && !candidates.length && !input.includes("{")) {
    const facts = memoryBullets(input);
    if (facts.length) documents.push({bots: [], facts, schedules: []});
  }
  if (!documents.length) {
    throw new AssistantImportError(broken
      ? "The reply looks cut off or isn't valid JSON. Ask your assistant to send the full export again in one code block."
      : "Couldn’t find an export. Send the prompt above to your assistant and paste its full reply.");
  }
  return {documents, broken};
}

/** Keep each outer JSON object intact, even if the first key is provider metadata. */
function bareObjects(source: string) {
  const found: string[] = [];
  for (let start = source.indexOf("{"); start >= 0 && found.length < 50; start = source.indexOf("{", start + 1)) {
    if (!/^\{\s*["“]/.test(source.slice(start, start + 40))) continue;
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

type Merged = { name: string; title: string; instructions: string; memories: string[]; handover: string;
  skills: {name: string; description: string; instructions: string}[]; routines: Record<string, unknown>[]; apps: string[] };

/** Join split replies but keep same-name bots with different roles separate. */
function mergeBots(documents: ExportDocument[], skipped: {bots: number; schedules: number}) {
  const bots: Merged[] = [];
  for (const raw of documents.flatMap(document => document.bots)) {
    const name = text(raw?.name).slice(0, importLimits.name);
    const title = text(raw?.title);
    const instructions = text(raw?.instructions);
    const matches = bots.filter(bot => bot.name.toLowerCase() === name.toLowerCase() &&
      (!instructions || !bot.instructions || bot.instructions === instructions) &&
      (!title || !bot.title || bot.title === title));
    if (!name || matches.length > 1 || (!matches.length && bots.length >= importLimits.bots)) {
      skipped.bots++;
      skipped.schedules += list(raw?.routines ?? raw?.schedules).length;
      continue;
    }
    const bot = matches[0] ?? { name, title, instructions, memories: [], handover: "", skills: [], routines: [], apps: [] };
    if (!matches.length) bots.push(bot);
    bot.title ||= title;
    bot.instructions ||= instructions;
    bot.handover ||= text(raw.handover);
    bot.memories.push(...strings(raw.memories));
    for (const skill of list<Record<string, unknown>>(raw.skills)) {
      const entry = { name: text(skill?.name), description: text(skill?.description), instructions: text(skill?.instructions) };
      if (entry.name && entry.instructions && !bot.skills.some(existing => existing.name === entry.name)) bot.skills.push(entry);
    }
    bot.routines.push(...list<Record<string, unknown>>(raw.routines ?? raw.schedules));
    bot.apps.push(...list<Record<string, unknown>>(raw.apps).map(app => text(app?.name)).filter(Boolean));
  }
  // A single-assistant export can put schedules alongside its only bot.
  for (const document of documents) {
    const onlyBot = document.bots.length === 1 ? document.bots[0]?.name : undefined;
    for (const schedule of document.schedules) {
      const owner = text(schedule?.bot_name ?? schedule?.bot ?? onlyBot).toLowerCase();
      const matches = bots.filter(bot => bot.name.toLowerCase() === owner);
      if (matches.length === 1) matches[0].routines.push(schedule);
      else skipped.schedules++;
    }
  }
  return bots;
}

/** Fit the assistant’s role, skills, notes and handover into one Bindu instructions field, dropping the least important parts first. */
function composeInstructions(bot: Merged, notes: string[]) {
  const role = [bot.title && `Role: ${bot.title}`, bot.instructions].filter(Boolean).join("\n\n");
  const parts = [
    { label: "skills", text: bot.skills.length ? "Imported skills. Follow the matching one when it applies.\n\n" +
      bot.skills.map(skill => `${skill.name}${skill.description ? ` (use when: ${skill.description})` : ""}\n${skill.instructions}`).join("\n\n") : "" },
    { label: "work notes", text: bot.memories.length ? "Imported notes:\n" + bot.memories.map(line => "- " + line).join("\n") : "" },
    { label: "handover note", text: bot.handover ? "Handover:\n" + bot.handover : "" },
  ].filter(part => part.text);
  let result = role.slice(0, importLimits.instructions);
  if (role.length > importLimits.instructions) notes.push("Instructions were shortened to fit Bindu's 20,000-character limit.");
  for (const part of parts) {
    const next = result ? result + "\n\n" + part.text : part.text;
    if (next.length <= importLimits.instructions) result = next;
    else notes.push(`Left out the ${part.label}, which didn't fit in Bindu's 20,000-character instructions.`);
  }
  return result;
}

/** Only register a complete instruction with a readable time and a known owner. */
function routinesFor(bot: Merged, fallbackZone?: string) {
  const schedules: AssistantImportSchedule[] = [];
  const seen = new Set<string>();
  for (const routine of bot.routines) {
    if (!routine) continue;
    if (schedules.length >= importLimits.schedules) break;
    const trigger = text(routine.trigger).toLowerCase();
    if (trigger && trigger !== "schedule") continue;
    const parsed = scheduleInput.safeParse({
      prompt: text(routine.instruction) || text(routine.prompt),
      cron: text(routine.schedule_cron) || text(routine.cron),
      timezone: text(routine.timezone) || fallbackZone,
    });
    if (!parsed.success) continue;
    const key = JSON.stringify(parsed.data);
    if (seen.has(key)) continue;
    seen.add(key);
    schedules.push({ name: text(routine.name) || "Untitled routine", ...parsed.data,
      enabled: routine.paused !== true && routine.enabled !== false });
  }
  return schedules;
}

/** Keep usable sections independent, including facts from bots with no usable name. */
export function planAssistantImport(input: string, existing: {bots: {name: string; instructions: string}[]; memory: string},
  fallbackZone?: string, includeMemory = true) {
  const {documents, broken} = exportDocuments(input);
  const skipped = {bots: 0, schedules: 0, memory: 0};
  const bots: AssistantImportBot[] = [];
  const memory: string[] = [];
  const known = new Set(existing.memory.split("\n").map(line => line.replace(/^- /, "").replace(/ \((?:from Grok|imported)\)$/, "").toLowerCase()));
  // Normalize headings from the original Grok importer only for duplicate detection.
  const taken = new Map(existing.bots.map(bot => [bot.name.toLowerCase(), bot.instructions
    .replace("Skills carried over from Grok Bot.", "Imported skills.")
    .replace("Notes carried over from Grok Bot:", "Imported notes:")
    .replace("Handover from Grok Bot:", "Handover:") ]));
  for (const merged of mergeBots(documents, skipped)) {
    const notes: string[] = [];
    const withoutMemory = {...merged, memories: []};
    const instructions = composeInstructions(includeMemory ? merged : withoutMemory, notes);
    const schedules = routinesFor(merged, fallbackZone);
    skipped.schedules += merged.routines.length - schedules.length;
    if (merged.apps.length) notes.push("Reconnect any apps your bots need in Apps.");
    let name = merged.name;
    // A retry with a different memory choice must not start a second copy of a schedule.
    const variants = new Set([instructions]);
    if (merged.memories.length) variants.add(composeInstructions(includeMemory ? withoutMemory : merged, []));
    for (let n = 2; taken.has(name.toLowerCase()) && !variants.has(taken.get(name.toLowerCase())!); n++) {
      name = merged.name.slice(0, importLimits.name - String(n).length - 1) + " " + n;
    }
    const duplicate = taken.has(name.toLowerCase());
    taken.set(name.toLowerCase(), instructions);
    bots.push({name, instructions, schedules, notes, duplicate});
  }
  if (!includeMemory) return {bots, memory, skipped, broken};
  for (const document of documents) {
    const facts = [...document.facts, ...document.bots.flatMap(bot => strings(bot?.user_facts))];
    for (const fact of facts) {
      const cleaned = cleanLine(fact);
      if ("error" in cleaned || memory.length >= importLimits.facts) { skipped.memory++; continue; }
      const key = cleaned.line.toLowerCase();
      if (!known.has(key)) { memory.push(cleaned.line); known.add(key); }
    }
  }
  return {bots, memory, skipped, broken};
}
