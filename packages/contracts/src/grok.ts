/** One paste can contain the whole roster, a partial export or just shared memories. */
export const assistantExportFormat = "assistant-export";

const shape = `{
  "format": "${assistantExportFormat}",
  "version": 1,
  "user_facts": ["facts about me and my preferences, one per string"],
  "bots": [
    {
      "name": "bot name",
      "title": "bot label or job title, or empty",
      "instructions": "the role, job description and lasting rules I gave this bot",
      "memories": ["each thing you remember about the work, one string per fact"],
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

/** Ask once for everything the assistant can access without inventing missing details. */
export const assistantExportPrompt = `Export all my bots, their schedules and what you remember about me in one reply. Do not run, change, pause or delete anything.

Include every assistant or agent you can access, with one entry per bot. If you are my only assistant, return just yourself in the bots list. Use your usual name or "Assistant" if unnamed. Include only user-provided instructions and settings you can share.

If you cannot access some bots or schedules, export whatever you can. If only my memories are available, return user_facts with an empty bots list. Omit unknown values and never guess. Leave out passwords, keys, tokens, cookies, card numbers and sign-ins.

Reply with one JSON code block using this format. Replace the examples with real data. Use empty arrays for missing items.

${shape}

Include each bot's full instructions, skills and routines, including paused ones. Keep my wording where possible. Only include valid JSON inside the code block.`;

export type AssistantImportSchedule = { name: string; prompt: string; cron: string; timezone: string; enabled: boolean };

/** One Bindu bot the import will create, already shaped to Bindu's limits. */
export type AssistantImportBot = {
  name: string;
  instructions: string;
  schedules: AssistantImportSchedule[];
  /** Things that will not come over, in words the user can act on. */
  notes: string[];
  /** A bot with this name and instructions already exists, so it will be skipped. */
  duplicate: boolean;
};

export type AssistantImportInput = { text: string; timezone?: string; includeMemory: boolean };
export type AssistantImportResult = {
  bots: number;
  schedules: number;
  paused: number;
  memory: number;
  skipped: { bots: number; schedules: number; memory: number };
  notes: string[];
};
