/** Moving from Grok Bot. Grok Bot has no export button, so each Grok Bot writes its own setup as JSON
 * when the user sends it this prompt. The shape matches the `grok-bot-export` format other tools read,
 * so one export works in either place.
 */

export const grokExportFormat = "grok-bot-export";

const shape = `{
  "format": "${grokExportFormat}",
  "version": 1,
  "bots": [
    {
      "name": "your name",
      "title": "your label or job title, or empty",
      "instructions": "your full role, job description and lasting rules, verbatim where you can",
      "memories": ["each thing you remember about the work, one string per fact"],
      "user_facts": ["each fact you know about me (name, time zone, preferences), one per string"],
      "handover": "a short note on each ongoing piece of work: where it stands, next steps and open questions. Plain text, under 60 lines",
      "skills": [
        {"name": "skill name", "description": "when to use it", "instructions": "the complete skill text, verbatim"}
      ],
      "routines": [
        {"name": "routine name",
         "instruction": "the complete instruction the routine runs, verbatim",
         "trigger": "schedule | slack | github | email | webhook | other",
         "schedule_cron": "5-field cron expression in the routine's time zone, e.g. 0 8 * * 1-5, or empty",
         "timezone": "IANA time zone, e.g. Asia/Kolkata",
         "paused": false}
      ],
      "apps": [{"name": "connected app name"}]
    }
  ]
}`;

/** Sent to each Grok Bot. Its reply is pasted back into Bindu. */
export const grokExportPrompt = `I'm moving to another assistant and need a complete, machine-readable copy of your setup. Do not change, pause or delete anything.

Reply with one JSON document in a single \`\`\`json code block, with exactly this shape:

${shape}

Rules: include every routine you own (paused ones too) and every skill enabled for you, with full text, not summaries. Write the handover note yourself. If you cannot read something, leave it out and say so after the code block; never guess. Never include passwords, API keys, tokens, cookies or card numbers. Output valid JSON only inside the code block, with no comments.`;

/** A paused schedule the import will create. */
export type GrokImportSchedule = { name: string; prompt: string; cron: string; timezone: string };

/** One Bindu bot the import will create, already shaped to Bindu's limits. */
export type GrokImportBot = {
  name: string;
  instructions: string;
  schedules: GrokImportSchedule[];
  /** Things that will not come over, in words the user can act on. */
  notes: string[];
  /** A bot with this name and instructions already exists, so it is unselected by default. */
  duplicate: boolean;
};

export type GrokImportPreview = { bots: GrokImportBot[]; memory: string[] };
export type GrokImportSelection = { bots: Pick<GrokImportBot, "name" | "instructions" | "schedules">[]; memory: string[] };
export type GrokImportResult = { bots: number; schedules: number; memory: number; notes: string[] };
