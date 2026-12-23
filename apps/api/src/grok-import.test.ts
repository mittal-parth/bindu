import { expect, test } from "vitest";
import { GrokImportError, exportDocuments, grokPreview } from "./grok-import.js";

const exportOf = (...bots: object[]) => JSON.stringify({ format: "grok-bot-export", version: 1, bots }, null, 2);
const reply = (json: string) => `Here's my setup, exactly as requested.\n\n\`\`\`json\n${json}\n\`\`\`\n\nI left out nothing.`;
const empty = { bots: [], memory: "" };

const researcher = {
  name: "Researcher", title: "Market analyst", instructions: "Track EV battery prices and summarise weekly.",
  memories: ["Prefers sources from 2025 onwards"], user_facts: ["Lives in Pune", "Prefers short answers"],
  handover: "Weekly report draft is half done.",
  skills: [{ name: "Price table", description: "when comparing prices", instructions: "Make a 3-column table of item, price, source." }],
  routines: [
    { name: "Monday digest", instruction: "Send the weekly battery price digest.", trigger: "schedule", schedule_cron: "0 9 * * 1", timezone: "Asia/Kolkata", paused: false },
    { name: "Slack mentions", instruction: "Reply to mentions.", trigger: "slack", schedule_cron: "" },
    { name: "Broken", instruction: "Do something.", trigger: "schedule", schedule_cron: "every morning", timezone: "Asia/Kolkata" },
  ],
  apps: [{ name: "Gmail" }, { name: "Notion" }],
};

test("a pasted reply becomes a bot with folded instructions, paused schedules, notes and memory lines", () => {
  const preview = grokPreview(reply(exportOf(researcher)), empty);
  expect(preview.memory).toEqual(["Lives in Pune", "Prefers short answers"]);
  const [bot] = preview.bots;
  expect(bot).toMatchObject({ name: "Researcher", duplicate: false });
  expect(bot.instructions).toMatch(/^Role: Market analyst\n\nTrack EV battery prices/);
  expect(bot.instructions).toContain("Price table (use when: when comparing prices)\nMake a 3-column table");
  expect(bot.instructions).toContain("Notes carried over from Grok Bot:\n- Prefers sources from 2025 onwards");
  expect(bot.instructions).toContain("Handover from Grok Bot:\nWeekly report draft is half done.");
  expect(bot.schedules).toEqual([{ name: "Monday digest", prompt: "Send the weekly battery price digest.", cron: "0 9 * * 1", timezone: "Asia/Kolkata" }]);
  expect(bot.notes).toEqual([
    "\"Slack mentions\" runs on slack events, which Bindu can't do yet.",
    "\"Broken\" had no readable schedule. Ask this bot to set it up again.",
    "Reconnect Gmail, Notion from Apps if this bot needs them.",
  ]);
});

test("several replies, several bots per reply, and split parts all merge by bot name", () => {
  const writer = { name: "Writer", instructions: "Edit my blog posts.", user_facts: ["Lives in Pune", "Vegetarian"] };
  const part2 = { name: "researcher", memories: ["Uses INR for prices"], routines: [{ name: "Daily", instruction: "Check prices.", schedule_cron: "0 8 * * *", timezone: "UTC" }] };
  const pasted = reply(exportOf(researcher, writer)) + "\n\nAnd the next part:\n" + reply(exportOf(part2));
  const preview = grokPreview(pasted, { bots: [], memory: "- Vegetarian" });
  expect(preview.bots.map(bot => bot.name)).toEqual(["Researcher", "Writer"]);
  expect(preview.bots[0].instructions).toContain("- Uses INR for prices");
  expect(preview.bots[0].schedules.map(item => item.name)).toEqual(["Monday digest", "Daily"]);
  // Facts already in memory or repeated across bots are listed once.
  expect(preview.memory).toEqual(["Lives in Pune", "Prefers short answers"]);
});

test("bare JSON without a code fence and curly quotes still parse", () => {
  const bare = `Sure! ${exportOf({ name: "Planner", instructions: "Plan trips." }).replace(/"Plan trips."/, "“Plan trips.”")} Done.`;
  expect(grokPreview(bare, empty).bots[0]).toMatchObject({ name: "Planner", instructions: "Plan trips." });
});

test("existing bots are marked duplicate or given a distinct name", () => {
  const preview = grokPreview(reply(exportOf({ name: "Writer", instructions: "Edit my blog posts." }, { name: "Coach", instructions: "New coach." })),
    { bots: [{ name: "Writer", instructions: "Edit my blog posts." }, { name: "Coach", instructions: "Old coach." }], memory: "" });
  expect(preview.bots.map(({ name, duplicate }) => ({ name, duplicate }))).toEqual([{ name: "Writer", duplicate: true }, { name: "Coach 2", duplicate: false }]);
});

test("oversized parts drop handover first and say what was left out", () => {
  const preview = grokPreview(reply(exportOf({ name: "Big", instructions: "x".repeat(19_900), handover: "y".repeat(500) })), empty);
  expect(preview.bots[0].instructions).toHaveLength(19_900);
  expect(preview.bots[0].notes).toContain("Left out the handover note, which didn't fit in Bindu's 20,000-character instructions.");
});

test("secrets, cut-off replies and unrelated text are refused with guidance", () => {
  expect(() => exportDocuments(reply(exportOf({ name: "A", apps: [{ name: "Slack", api_key: "xoxb-123" }] })))).toThrow(/passwords or keys/);
  expect(() => exportDocuments(reply(exportOf(researcher).slice(0, 200)))).toThrow(/cut off/);
  expect(() => exportDocuments("Hi! How can I help you today?")).toThrow(GrokImportError);
  expect(() => exportDocuments("```json\n{\"format\":\"other\",\"bots\":[]}\n```")).toThrow(/doesn't look like/);
  expect(() => grokPreview(reply(exportOf({ title: "No name" })), empty)).toThrow(/no bots with a name/);
  // Token-shaped text inside instructions is redacted rather than imported.
  expect(grokPreview(reply(exportOf({ name: "K", instructions: "Use key sk-abcdef1234567890xyz for the API." })), empty).bots[0].instructions).toBe("Use key [redacted] for the API.");
});
