/** Ported product assertions from Companion's chat tests to the durable Bindu API. */
import { expect, test, type CDPSession, type Locator, type Page } from "@playwright/test";
import { signIn } from "./sign-in";
import { avatarColors } from "@bindu/contracts/avatar";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

async function capture(target: Page | Locator, name: string) {
  const directory = process.env.BINDU_SCREENSHOT_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await target.screenshot({ path: join(directory, name), animations: "disabled" });
}

async function createBot(page: Page, name: string, color?: string) {
  await expect(page.getByRole("button", { name: /^(New bot|Create a bot)$/i })).toHaveCount(1);
  await page.getByRole("navigation", { name: "Bots" }).getByRole("button", { name: "New bot", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill(name);
  if (color) await page.getByRole("radio", { name: color, exact: true }).click();
  await page.getByRole("button", { name: "Create bot", exact: true }).click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/bots\//);
}
async function send(page: Page, prompt: string) {
  await page.getByRole("textbox", { name: "Message" }).fill(prompt);
  await page.getByRole("button", { name: "Send message" }).click();
}

async function editBot(page: Page, name: string) {
  await page.getByRole("link", { name: new RegExp(name) }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Edit bot" }).click();
}

test("streams and reconnects without duplicates; persists by bot and account", async ({ page, browser, request }) => {
  await signIn(page);
  const name = "Reader";
  await createBot(page, name);
  const firstBotUrl = page.url();
  let cut = false;
  let resumed = false;
  // Simulate a transport failure after the first complete event. The next
  // request must carry that cursor and replay without repeating the prompt.
  await page.route("**/api/bindu/bots/*/runs/*/events?cursor=*", async (route) => {
    const cursor = route.request().headers()["last-event-id"];
    if (cut) { if (Number(cursor) > 0) resumed = true; return route.continue(); }
    cut = true;
    const response = await route.fetch();
    const body = await response.text();
    const first = body.slice(0, body.indexOf("\n\n") + 2);
    await route.fulfill({ status: 200, contentType: "text/event-stream", body: first });
  });
  await send(page, "Hello, Bindu!");
  await expect(page.getByTestId("assistant-reply")).toHaveText("I received your message: Hello, Bindu!");
  expect(resumed).toBe(true);
  await capture(page, "streamed-chat.png");
  await page.unroute("**/api/bindu/bots/*/runs/*/events?cursor=*");
  await page.reload();
  await expect(page.getByTestId("assistant-reply")).toHaveText("I received your message: Hello, Bindu!");
  await createBot(page, "Writer");
  await expect(page.getByRole("log").getByText("Hello, Bindu!", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("navigation").getByText("I received your message: Hello, Bindu!", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: new RegExp(name) }).click();
  await expect(page.getByTestId("assistant-reply")).toHaveText("I received your message: Hello, Bindu!");
  const second = await browser.newContext({ baseURL: new URL(firstBotUrl).origin, reducedMotion: "reduce" });
  const bob = await second.newPage();
  await signIn(bob, "Bob");
  await bob.goto(firstBotUrl);
  await expect(bob.getByRole("heading", { name: "Bot not found" })).toBeVisible();
  const unauthenticated = await request.get(`http://127.0.0.1:3001/api/bindu/bots`);
  expect(unauthenticated.status()).toBe(401);
  await second.close();
});

test("specialist attribution appears immediately above the reply", async ({page}) => {
  await signIn(page);
  await createBot(page, "Trip Planner");
  await page.route("**/api/bindu/bots/*/runs/*/events?cursor=*", async route => {
    const runId = new URL(route.request().url()).pathname.split("/").at(-2)!;
    const at = new Date().toISOString();
    const responses = [
      {type: "consultation", consultation: {id: "weather-turn", botId: "weather", botName: "Weather Planner", status: "completed"}},
      {type: "consultation", consultation: {id: "transit-turn", botId: "transit", botName: "Transit Planner", status: "completed"}},
      {type: "text", text: "Pack a raincoat and take the bus."},
      {type: "status", status: "completed"},
    ];
    await route.fulfill({status: 200, contentType: "text/event-stream", body: responses.map((event, index) =>
      `id: ${index + 1}\ndata: ${JSON.stringify({...event, id: index + 1, runId, at})}\n\n`).join("")});
  });
  await send(page, "Ask Weather Planner and Transit Planner.");
  const attribution = page.getByTestId("bot-attribution");
  await expect(attribution).toHaveText("With input from Weather Planner and Transit Planner");
  const reply = page.getByTestId("assistant-reply");
  await expect(reply).toHaveText("Pack a raincoat and take the bus.");
  const labelBounds = await attribution.boundingBox();
  const replyBounds = await reply.boundingBox();
  expect(labelBounds!.y + labelBounds!.height).toBeLessThanOrEqual(replyBounds!.y);
  await capture(page.getByRole("log"), "bot-consultation.png");
});

test("a bot handoff appears in the receiving chat with the sending bot above it", async ({page}) => {
  await signIn(page);
  await createBot(page, "Weather Planner");
  const botId = new URL(page.url()).pathname.split("/").at(-1)!;
  const at = new Date().toISOString();
  const runId = "weather-turn";
  const prompt = "What should we pack for light rain in Lisbon?";
  const reply = "Bring a light waterproof jacket.";
  await page.route(`**/api/bindu/bots/${botId}/history*`, async route => {
    const after = new URL(route.request().url()).searchParams.has("after");
    await route.fulfill({json: {runs: after ? [] : [{
      id: runId, botId, prompt, status: "completed", createdAt: at,
      handoff: {sourceRunId: "trip-turn", sourceBotId: "trip", sourceBotName: "Trip Planner", taskId: "task", deadline: Date.now()},
      events: [
        {id: 1, runId, at, type: "text", text: reply},
        {id: 2, runId, at, type: "status", status: "completed"},
      ],
    }]}});
  });
  await page.reload();
  const log = page.getByRole("log");
  const attribution = log.getByTestId("handoff-sender");
  await expect(attribution).toHaveText("From Trip Planner");
  const request = log.getByText(prompt, {exact: true});
  await expect(request).toBeVisible();
  await expect(log.getByTestId("assistant-reply")).toHaveText(reply);
  const labelBounds = await attribution.boundingBox();
  const requestBounds = await request.boundingBox();
  expect(labelBounds!.y + labelBounds!.height).toBeLessThanOrEqual(requestBounds!.y);
  await capture(log, "received-bot-handoff.png");
  await request.hover();
  await request.locator("xpath=../..").getByRole("button", {name: "Reply", exact: true}).click();
  await expect(page.getByRole("region", {name: "Replying to"}).getByText("Trip Planner", {exact: true})).toBeVisible();
});

test("sidebar keeps the last message of an unopened bot after reload", async ({page}) => {
  await signIn(page);
  await createBot(page, "Garden");
  const nav = page.getByRole("navigation", {name:"Bots"});
  const garden = nav.locator(`a[href="${new URL(page.url()).pathname}"]`);
  await send(page,"Water the peas");
  const reply = "I received your message: Water the peas";
  await expect(garden).toContainText(reply);
  await createBot(page, "Recipes");
  const recipes = nav.locator(`a[href="${new URL(page.url()).pathname}"]`);
  await send(page,"Plan lunch");
  await expect(page.getByTestId("assistant-reply")).toContainText("Plan lunch");
  await page.reload();
  await expect(garden).toContainText(reply);
  await expect(recipes).toContainText("I received your message: Plan lunch");
  await capture(nav, "sidebar-previews.png");
});

test("Send shows the draft before activity, dismisses the keyboard and recovers after failure", async ({ page }) => {
  await signIn(page);
  await createBot(page, "Messenger");
  await page.setViewportSize({width:390, height:750});
  await page.emulateMedia({ reducedMotion:"no-preference" });
  const input = page.getByRole("textbox", {name:"Message"});
  const button = page.getByRole("button", {name:"Send message"});
  const log = page.getByRole("log");
  const bubble = log.locator(".is-user .chat-bubble");
  const activity = log.getByTestId("turn-activity");
  const path = "**/api/bindu/bots/*/runs";
  const gate = Promise.withResolvers<void>();
  await page.route(path, async route => {
    await gate.promise;
    await route.continue();
  }, {times:1});
  await input.fill("First");
  await input.press("Shift+Enter");
  await input.pressSequentially("Second");
  await expect(input).toHaveValue("First\nSecond");
  await expect(bubble).toHaveCount(0);
  await button.click();
  await expect(bubble).toHaveText("First\nSecond");
  await expect(bubble).toBeInViewport();
  await expect(input).toHaveValue("");
  await expect(input).not.toBeFocused();
  await expect(button).toBeDisabled();
  await expect(activity).toHaveCount(0);
  gate.resolve();
  await expect(activity).toBeVisible();
  await expect(bubble).toHaveCount(1);
  await expect(input).not.toBeFocused();
  await page.route(path, route => route.fulfill({status:503,json:{error:"Try again"}}), {times:1});
  await send(page,"Keep my draft");
  await expect(input).toHaveValue("Keep my draft");
  await expect(button).toBeEnabled();
  await expect(bubble).toHaveCount(1);
});

test("copy and reply apply to a single message and preserve the draft", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await signIn(page);
  await createBot(page, "Notebook");
  await send(page, "Keep the blue cover");
  const log = page.getByRole("log");
  const user = log.locator(".is-user").first();
  const assistant = log.locator(".is-assistant").first();
  const answer = "I received your message: Keep the blue cover";
  await expect(assistant.getByTestId("assistant-reply")).toHaveText(answer);
  await expect(assistant.locator(".message-actions")).toHaveCSS("opacity", "0");
  await assistant.getByTestId("assistant-reply").hover();
  await expect(assistant.locator(".message-actions")).toHaveCSS("opacity", "1");
  await assistant.getByRole("button", { name:"More message options" }).click();
  const menu = page.getByRole("menu");
  await expect(menu.locator("time")).toContainText("Today");
  await expect(menu.getByRole("menuitem")).toHaveCount(1);
  await capture(page, "message-options.png");
  await menu.getByRole("menuitem", {name:"Copy"}).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(answer);

  const input = page.getByRole("textbox", {name:"Message"});
  const preview = page.getByRole("region", {name:"Replying to"});
  await input.fill("What about the back?");
  await user.locator(".chat-bubble").hover();
  await user.getByRole("button", {name:"Reply"}).click();
  await expect(preview).toContainText("You");
  await expect(input).toBeFocused();
  await assistant.getByTestId("assistant-reply").hover();
  await assistant.getByRole("button", {name:"Reply"}).click();
  await expect(preview).toHaveCount(1);
  await expect(preview).toContainText(answer);
  await expect(preview).not.toContainText("You");
  await expect(assistant.getByRole("status")).toHaveCount(0);
  await capture(page, "reply-preview.png");
  await page.getByRole("button", {name:"Cancel reply"}).click();
  await expect(preview).toHaveCount(0);
  await expect(input).toHaveValue("What about the back?");

  await page.setViewportSize({width:390, height:750});
  await assistant.getByTestId("assistant-reply").hover();
  await assistant.getByRole("button", {name:"More message options"}).click();
  await menu.getByRole("menuitem", {name:"Reply"}).click();
  await expect(input).toBeFocused();
  await input.press("Shift+Enter");
  await expect(input).toHaveValue("What about the back?\n");
  await expect(preview).toHaveCount(1);
  await expect(log.locator(".is-user")).toHaveCount(1);
  await page.getByRole("button", {name:"Send message"}).click();
  await expect(input).not.toBeFocused();
  await expect(preview).toHaveCount(0);
  await expect(log.locator("article")).toHaveCount(2);
  await expect(log.locator(".is-user")).toHaveCount(2);
  await page.reload();
  const sent = log.locator(".is-user").last();
  await expect(sent).toContainText(answer);
  await expect(sent).toContainText("What about the back?");
  await expect(log.locator("article > time")).toHaveCount(1);
  await capture(page, "reply-mobile.png");
});

test("switching bots keeps navigation mounted across clicks and browser history", async ({ page }) => {
  await signIn(page);
  await createBot(page, "North");
  const north = page.url();
  await createBot(page, "South");
  const south = page.url();
  const nav = page.getByRole("navigation", { name: "Bots" });
  const canvas = await nav.getByRole("link", { name: /North/ }).locator("canvas").elementHandle();
  const requests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/bindu/bots") requests.push(request.url());
  });
  await nav.getByRole("link", { name: /North/ }).click();
  await expect(page).toHaveURL(north);
  await expect(page.getByRole("heading", { name: "North", exact: true })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(south);
  await expect(page.getByRole("heading", { name: "South", exact: true })).toBeVisible();
  await page.goForward();
  await expect(nav.getByRole("link", { name: /North/ })).toHaveAttribute("aria-current", "page");
  expect(await canvas.evaluate((element) => element.isConnected)).toBe(true);
  expect(requests).toEqual([]);

  // Editing another row must leave this bot's conversation and draft in place.
  const draft = page.getByRole("textbox", { name: "Message" });
  await draft.fill("For North");
  await editBot(page, "South");
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("South");
  await page.getByLabel("Name", { exact: true }).fill("South pole");
  await page.getByRole("button", { name: "Save settings" }).click();
  const renamed = nav.getByRole("link", { name: "South pole" });
  await expect(renamed).toBeVisible();
  await expect(page).toHaveURL(north);
  await expect(draft).toHaveValue("For North");
  await renamed.press("Shift+F10");
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("South pole");
  await page.keyboard.press("Escape");
});

test("renders Markdown in assistant replies after streaming and reload", async ({ page }) => {
  await signIn(page);
  await createBot(page, "Markdown assistant");
  await send(page, [
    "Markdown sample",
    "",
    "## Checklist",
    "",
    "- **Read** the [guide](https://example.com/guide)",
    "",
    "| Item | Status |",
    "| --- | --- |",
    "| Draft | Ready |",
    "",
    "```js",
    "const ready = true;",
    "```",
    "",
    "![Remote image](https://example.com/image.png)",
  ].join("\n"));

  const reply = page.getByTestId("assistant-reply");
  await expect(reply.getByRole("heading", { name: "Checklist" })).toBeVisible();
  await expect(reply.getByRole("listitem").locator('[data-streamdown="strong"]')).toHaveText("Read");
  await expect(reply.getByRole("button", { name: "guide", exact: true })).toBeVisible();
  await expect(reply.getByRole("cell", { name: "Ready" })).toBeVisible();
  await expect(reply.locator("pre")).toContainText("const ready = true;");
  await expect(page.getByTestId("turn-activity")).toHaveCount(0);
  await expect(reply.locator("img")).toHaveCount(0);
  await page.reload();
  await expect(reply.getByRole("heading", { name: "Checklist" })).toBeVisible();
  await expect(reply.getByRole("cell", { name: "Ready" })).toBeVisible();
  await capture(reply, "markdown-chat.png");
});

test("schedule panel, approvals and browser artifacts", async ({ page, request }) => {
  await signIn(page);
  const name = "Morning assistant";
  await createBot(page, name);
  await send(page, "Send me a morning brief every day at 9 AM India time.");
  await page.getByRole("button", { name: `Schedules for ${name}` }).click();
  const panel = page.getByRole("complementary", { name: "Schedules" });
  await expect(panel.getByText("Send me a morning brief", { exact: true })).toBeVisible();
  await panel.getByRole("switch", { name: "Disable Send me a morning brief" }).click();
  await expect(panel.getByRole("switch", { name: "Enable Send me a morning brief" })).not.toBeChecked();
  await panel.getByRole("switch", { name: "Enable Send me a morning brief" }).click();
  await expect(panel.getByRole("switch", { name: "Disable Send me a morning brief" })).toBeChecked();
  await expect(panel.getByText(/09:00 AM, every day/i)).toBeVisible();
  await expect(panel.getByText("0 9 * * *",{exact:false})).toHaveCount(0);
  await expect(panel.getByRole("button",{name:"See bot’s screen"})).toBeVisible();
  await capture(page, "schedule-panel.png");
  await panel.getByRole("button", { name: "Close schedules" }).click();
  await send(page, "/approve Write a demo draft");
  const approval = page.getByRole("region", { name: "Approval required" });
  await approval.getByRole("button", { name: "Deny" }).click();
  await expect(page.getByRole("log").getByText("Action denied; nothing was executed.")).toBeVisible();
  await send(page,"Open the browser");
  await expect(page.getByTestId("assistant-reply").last()).toHaveText("I received your message: Open the browser");
  await expect(page.getByRole("button",{name:"Open browser"})).toHaveCount(0);
  await page.getByRole("button",{name:`Schedules for ${name}`}).click();
  await panel.getByRole("button",{name:"See bot’s screen"}).click();
  const screen = page.getByRole("dialog");
  await expect(screen).toBeVisible();
  await screen.getByRole("button",{name:"Open browser"}).click();
  const opened = screen.getByRole("region",{name:"Browser session"});
  await expect(opened.getByRole("img", { name: "Browser live view" })).toBeVisible();
  await expect(screen.getByRole("combobox")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await panel.getByRole("button", { name: "Close schedules" }).click();
  await send(page, "A text-only follow-up");
  await expect(page.getByTestId("assistant-reply").last()).toContainText("A text-only follow-up");
  await page.getByRole("button", { name: `Schedules for ${name}` }).click();
  await panel.getByRole("button", { name: "See bot’s screen" }).click();
  await expect(opened.getByRole("img", { name: "Browser live view" })).toBeVisible();
  const control = opened.getByRole("button", { name: "Take control" });
  const dialogBox = await screen.boundingBox();
  const controlBox = await control.boundingBox();
  expect(dialogBox?.width).toBeGreaterThanOrEqual((page.viewportSize()?.width ?? 0)-2);
  expect(controlBox!.y + controlBox!.height).toBeGreaterThan(dialogBox!.y + dialogBox!.height - 85);
  await capture(page,"browser-screen.png");
  await control.click();
  await expect(opened.getByText("You have control")).toBeVisible();
  await opened.getByRole("button", { name: "Sign in to demo account" }).click();
  await opened.getByRole("button", { name: "Hand back" }).click();
  const screenshot = page.waitForResponse((response) => response.url().endsWith("/screenshot") && response.request().method() === "POST");
  await opened.getByRole("button", { name: "Screenshot" }).click();
  const artifact = await (await screenshot).json() as { id: string };
  await expect(opened.getByRole("img", { name: "Browser screenshot" })).toBeVisible();
  await opened.getByRole("button", { name: "Close browser" }).click();
  await opened.getByRole("button", { name: "Open replay" }).click();
  await expect(opened.getByRole("img", { name: "Browser replay frame" })).toBeVisible();
  await capture(page, "browser-replay.png");
  const denied = await request.get(`http://127.0.0.1:3001/api/bindu/artifacts/${artifact.id}`, { headers: { Authorization: "Bearer fixture-bob" } });
  expect(denied.status()).toBe(404);
  await page.reload();
  await page.getByRole("button",{name:"View browser activity"}).click();
  await expect(page.getByRole("dialog").getByRole("img", { name: "Browser screenshot" })).toBeVisible();
});

test("fixture inbox connection persists, and sign-out protects the conversation route", async ({ page }) => {
  await signIn(page);
  await createBot(page, "Inbox assistant");
  const address = page.url();
  await page.getByRole("button", { name: "Connections", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Connect apps" });
  await panel.getByRole("button", { name: "Connect demo inbox" }).click();
  await expect(panel.getByText("Demo inbox · connected", {exact:true})).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Connections", exact: true }).click();
  await expect(panel.getByText("Demo inbox · connected", {exact:true})).toBeVisible();
  await panel.getByRole("button", { name: "Read inbox" }).click();
  await expect(panel.getByText("Welcome to the demo inbox")).toBeVisible();
  await panel.getByRole("button", { name: "Close connections" }).click();
  await page.getByRole("button", { name: "Profile" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByRole("link", { name: "Get started" }).first()).toBeVisible();
  await page.goto(address);
  await expect(page.getByRole("button", { name: "Continue as Alice" })).toBeVisible();
});

test("reload and bot switches show the complete history at the bottom on the first frame", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 650 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await signIn(page);
  const names = ["Notes archive", "Travel archive"];
  for (const name of names) {
    await createBot(page, name);
    await send(page, Array.from({ length: 28 }, (_, i) => `Line ${i + 1}`).join("\n"));
    await expect(page.getByTestId("assistant-reply")).toHaveCount(1);
    await expect(page.getByTestId("turn-activity")).toHaveCount(0);
    await send(page, `Latest in ${name}`);
    await expect(page.getByTestId("assistant-reply")).toHaveCount(2);
    await expect(page.getByTestId("turn-activity")).toHaveCount(0);
  }

  // Capture the first visible frame of each transcript, before late replies can move it.
  await page.addInitScript(() => {
    function measureHistory() {
      const log = document.querySelector<HTMLElement>('[role="log"] > div');
      if (log && !log.dataset.openingGap && log.querySelector("article") && log.checkVisibility({ visibilityProperty: true })) {
        log.dataset.openingGap = String(log.scrollHeight - log.clientHeight - log.scrollTop);
        log.dataset.openingHeight = String(log.scrollHeight);
        log.dataset.openingReplies = String(log.querySelectorAll('[data-testid="assistant-reply"]').length);
      }
      requestAnimationFrame(measureHistory);
    }
    requestAnimationFrame(measureHistory);
  });
  async function checkOpening(name: string) {
    const chat = page.getByRole("region", { name: `Chat with ${name}` });
    const scroller = chat.getByRole("log").locator(":scope > div").first();
    await expect(chat.getByTestId("assistant-reply").last()).toHaveText(`I received your message: Latest in ${name}`);
    await expect(scroller).toHaveAttribute("data-opening-gap", /^[01]$/);
    await expect(scroller).toHaveAttribute("data-opening-replies", "2");
    expect(await scroller.evaluate(el => el.scrollHeight - Number(el.dataset.openingHeight))).toBe(0);
  }
  await page.reload();
  await checkOpening(names[1]);
  for (const name of names) {
    await page.getByRole("link", { name: new RegExp(name) }).click();
    await checkOpening(name);
  }
});

test("older pages keep the visible message steady and cached bot switches work before refresh", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 650 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await signIn(page);
  await createBot(page, "Other notebook");
  await createBot(page, "Paged notebook");
  const botId = new URL(page.url()).pathname.split("/").at(-1)!;
  const history = Array.from({ length: 45 }, (_, i) => ({
    id: String(i), botId, prompt: `Note ${i}`, scheduled: false, status: "completed", createdAt: new Date(i).toISOString(),
    events: [{ id: i + 1, runId: String(i), type: "text", text: `Reply ${i}. ${"A line of text. ".repeat(i % 7)}` }],
  }));
  const older: string[] = [];
  let releaseOlder!: () => void;
  const waitOlder = new Promise<void>(resolve => { releaseOlder = resolve; });
  let releaseRefresh!: () => void;
  const waitRefresh = new Promise<void>(resolve => { releaseRefresh = resolve; });
  let holdRefresh = false;
  let openings = 0;
  await page.route(`**/bots/${botId}/history*`, async route => {
    const query = new URL(route.request().url()).searchParams;
    if (query.has("after")) {
      if (holdRefresh) await waitRefresh;
      return route.fulfill({ json: { runs: history.slice(Number(query.get("after")) + 1) } });
    }
    const before = query.get("before");
    if (before) {
      older.push(before);
      await waitOlder;
    } else openings++;
    const end = Number(before ?? history.length);
    const runs = history.slice(Math.max(0, end - 20), end);
    return route.fulfill({ json: { runs, before: end > 20 ? runs[0].id : undefined, previousCreatedAt: history[end - 21]?.createdAt } });
  });
  await page.reload();
  const log = page.getByRole("log");
  const scroller = log.locator(":scope > div").first();
  const rows = log.getByRole("article");
  await expect(rows).toHaveCount(20);
  await expect(rows.first()).toHaveId("run-25");
  await expect(rows.last()).toHaveId("run-44");
  await scroller.evaluate(el => { el.scrollTop = 330; });
  await expect.poll(() => older).toEqual(["25"]);
  // Keep reading while the request is pending. Sample every frame including the prepend.
  await scroller.evaluate(el => { el.scrollTop = 130; });
  const anchor = log.locator("#run-26");
  const top = await anchor.evaluate(el => {
    const start = el.getBoundingClientRect().top;
    let frames = 0;
    function sample() {
      if (!el.isConnected) return;
      if (Math.abs(el.getBoundingClientRect().top - start) > 1) el.setAttribute("data-jumped", "true");
      if (document.getElementById("run-5") && ++frames === 4) el.setAttribute("data-sampled", "true");
      else requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
    return start;
  });
  releaseOlder();
  await expect(rows).toHaveCount(40);
  await expect(anchor).toHaveAttribute("data-sampled", "true");
  await expect(anchor).not.toHaveAttribute("data-jumped", "true");

  await page.getByRole("link", { name: /Other notebook/ }).click();
  await expect(page.getByRole("heading", { name: "Say hello to Other notebook" })).toBeVisible();
  holdRefresh = true;
  await page.getByRole("link", { name: /Paged notebook/ }).click();
  await expect(rows).toHaveCount(40);
  expect(Math.abs(await anchor.evaluate(el => el.getBoundingClientRect().top) - top)).toBeLessThanOrEqual(1);
  expect(openings).toBe(1);
  history.push({ ...history[44], id: "45", scheduled: true, prompt: "Scheduled note", events: [
    { id: 46, runId: "45", type: "text", text: "New while away" },
  ] });
  releaseRefresh();
  await expect(rows.last()).toContainText("New while away");
  await expect(rows.last().locator(".is-user")).toHaveCount(0);
  expect(Math.abs(await anchor.evaluate(el => el.getBoundingClientRect().top) - top)).toBeLessThanOrEqual(1);

  await page.setViewportSize({ width: 390, height: 740 });
  await scroller.evaluate(el => { el.scrollTop = 100; });
  await expect(rows).toHaveCount(46);
  await expect(rows.first()).toHaveId("run-0");
  await scroller.evaluate(el => { el.scrollTop = 0; });
  await expect(rows.first()).toBeInViewport();
  expect(older).toEqual(["25", "5"]);
  await page.reload();
  await expect(rows).toHaveCount(20);
  expect(openings).toBe(2);
  await expect(rows.last().getByTestId("assistant-reply")).toHaveText("New while away");
  await expect(rows.last().locator(".is-user")).toHaveCount(0);
  await expect(log.getByText("Note 44", { exact: true })).toBeVisible();
});

test("long chat bubbles stay separated and the hidden transcript scrollbar still scrolls", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 650 });
  await page.emulateMedia({ colorScheme: "dark" });
  await signIn(page);
  await createBot(page, "Transcript assistant", "Blue");
  const lines = Array.from({ length: 18 }, (_, index) => `Message line ${index + 1}`);
  const prompt = [...lines, "LongUnbrokenText".repeat(15)].join("\n");
  await send(page, prompt);

  const transcript = page.getByRole("log");
  const firstRun = transcript.locator("article").first();
  const reply = firstRun.getByTestId("assistant-reply");
  const user = firstRun.locator(".is-user > div");
  await expect(reply).toBeVisible();
  await expect(transcript.getByTestId("turn-activity")).toHaveCount(0);
  await expect(transcript.locator("article [data-shape]")).toHaveCount(0);
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  await expect(user).toHaveCSS("--chat-avatar-color", "#1f7cf2");
  const blueTint = await user.evaluate((bubble) => getComputedStyle(bubble).backgroundColor);
  const replyColor = await reply.evaluate((bubble) => getComputedStyle(bubble).backgroundColor);

  const scroller = transcript.locator(":scope > div").first();
  await expect(scroller).toHaveCSS("scrollbar-width", "none");
  const distanceFromBottom = () => scroller.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop);
  await expect.poll(distanceFromBottom).toBeLessThan(2);
  await expect(user).toHaveCSS("font-size", "15px");
  await expect(reply).toHaveCSS("font-size", "15px");
  await transcript.hover();
  await page.mouse.wheel(0, -400);
  const latest = page.getByRole("button", { name: "Scroll to latest message" });
  await expect(latest).toBeVisible();
  await expect.poll(distanceFromBottom).toBeGreaterThan(50);
  await latest.click();
  await expect.poll(distanceFromBottom).toBeLessThan(2);
  await expect(latest).toHaveCount(0);

  await send(page, "Could you summarize that in a sentence?");
  const followUp = transcript.locator(".is-user > div").last();
  await expect(transcript.getByTestId("assistant-reply")).toHaveCount(2);
  await expect(transcript.getByTestId("turn-activity")).toHaveCount(0);

  async function checkBubbleLayout(widthFraction: number) {
    // Read all positions in one frame while the transcript may still be scrolling.
    const { row, right, left, next } = await firstRun.evaluate((article) => ({
      row: article.getBoundingClientRect().toJSON(),
      right: article.querySelector(".is-user > div")!.getBoundingClientRect().toJSON(),
      left: article.querySelector('[data-testid="assistant-reply"]')!.getBoundingClientRect().toJSON(),
      next: article.nextElementSibling!.querySelector(".is-user > div")!.getBoundingClientRect().toJSON(),
    }));
    const widthLimit = row.width * widthFraction;
    expect(right.width).toBeCloseTo(widthLimit, 0);
    expect(left.width).toBeCloseTo(widthLimit, 0);
    expect(right.x).toBeGreaterThan(left.x + 20);
    expect(left.x).toBeCloseTo(row.x, 0);
    expect(right.x + right.width).toBeCloseTo(row.x + row.width, 0);
    expect(left.y - (right.y + right.height)).toBeGreaterThanOrEqual(16);
    expect(next.y - (left.y + left.height)).toBeGreaterThanOrEqual(16);
    expect(await scroller.evaluate((element) => element.scrollWidth)).toBe(await scroller.evaluate((element) => element.clientWidth));
  }

  await checkBubbleLayout(0.82);
  await editBot(page, "Transcript assistant");
  const settings = page.getByRole("dialog");
  await settings.getByRole("radio", { name: "Orange", exact: true }).click();
  await settings.getByRole("button", { name: "Save settings" }).click();
  await expect(user).toHaveCSS("--chat-avatar-color", "#ff6a1a");
  await expect(user).not.toHaveCSS("background-color", blueTint);
  await expect(user).not.toHaveCSS("background-color", "rgb(255, 106, 26)");
  const orangeTint = await user.evaluate((bubble) => getComputedStyle(bubble).backgroundColor);
  await expect(followUp).toHaveCSS("background-color", orangeTint);
  await expect(reply).toHaveCSS("background-color", replyColor);
  await page.setViewportSize({ width: 1420, height: 760 });
  await expect(firstRun).toHaveCSS("width", "864px");
  await checkBubbleLayout(0.82);
  await capture(page, "chat-bubbles-wide.png");
  const title = page.getByRole("button", { name: "Schedules for Transcript assistant" });
  async function checkFloatingTitle() {
    const box = (await title.boundingBox())!;
    const log = (await transcript.boundingBox())!;
    expect(box.x + box.width / 2).toBeCloseTo(log.x + log.width / 2, 0);
    expect(box.y).toBeGreaterThanOrEqual(log.y);
    expect(box.y + box.height).toBeLessThan(log.y + 80);
  }
  await expect(page.getByRole("button", { name: "Bot settings" })).toHaveCount(0);
  await checkFloatingTitle();
  await title.click();
  await expect(page.getByRole("complementary", { name: "Schedules" }).getByText("No schedules")).toBeVisible();
  await checkFloatingTitle();
  await scroller.evaluate((element) => { element.scrollTop = element.scrollHeight; });

  async function checkPaletteContrast() {
    const contrasts = await user.evaluate((bubble, colors) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d", { willReadFrequently: true })!;
      const weights = [0.2126, 0.7152, 0.0722];
      function luminance(color: string) {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        const rgb = context.getImageData(0, 0, 1, 1).data.slice(0, 3);
        return Array.from(rgb, (value) => value / 255).reduce((total, channel, index) =>
          total + weights[index] * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4), 0);
      }

      // Exercise the rendered theme styles for each avatar color without changing the saved bot.
      const style = (bubble as HTMLElement).style;
      try {
        return colors.map(({ name, value }) => {
          style.setProperty("--chat-avatar-color", value);
          const { backgroundColor, color } = getComputedStyle(bubble);
          const background = luminance(backgroundColor);
          const foreground = luminance(color);
          const ratio = (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05);
          return { name, ratio };
        });
      } finally {
        style.removeProperty("--chat-avatar-color");
      }
    }, avatarColors);
    for (const { name, ratio } of contrasts) expect(ratio, name).toBeGreaterThanOrEqual(4.5);
  }

  await checkPaletteContrast();
  await capture(page, "chat-bubbles.png");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  await expect(user).not.toHaveCSS("background-color", orangeTint);
  await checkPaletteContrast();
  await capture(page, "chat-bubbles-light.png");
  await page.getByRole("button", { name: "Close schedules" }).click();
  await page.setViewportSize({ width: 360, height: 720 });
  await checkBubbleLayout(0.9);
  await capture(page, "chat-bubbles-mobile.png");
});

test("only the hovered avatar reacts across sign-in, bot list, chat and schedules", async ({ page }) => {
  // Disable idle bobbing and blinking so only a targeted gaze changes the bitmap.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/sign-in");
  const signInAvatars = page.locator(".welcome-field .doodle");
  await expect(page.locator(".bindu-mark")).toHaveCSS("background-image", /bindu\.svg/);
  await expect(signInAvatars).toHaveCount(3);
  const doodleEyes = signInAvatars.locator(".bot-eyes");
  await signInAvatars.first().hover();
  await expect(doodleEyes.first()).not.toHaveCSS("translate", "none");
  await expect(doodleEyes.nth(1)).toHaveCSS("translate", "none");
  await expect(doodleEyes.last()).toHaveCSS("translate", "none");
  await page.mouse.move(1, 1);
  await expect(doodleEyes.first()).toHaveCSS("translate", "none");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  async function checkMovement(avatar: Locator, neighbors: Locator[] = []) {
    await avatar.scrollIntoViewIfNeeded();
    const frame = (item: Locator) => item.locator("canvas").evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
    const others = () => Promise.all(neighbors.map(frame));
    const box = (await avatar.boundingBox())!;
    const y = box.y + box.height / 2;
    const idle = await frame(avatar);
    const before = await others();
    await page.mouse.move(box.x + 2, y);
    await expect.poll(() => frame(avatar)).not.toBe(idle);
    const left = await frame(avatar);
    await page.mouse.move(box.x + box.width - 2, y);
    await expect.poll(() => frame(avatar)).not.toBe(left);
    await expect(avatar.locator(":scope > div")).toHaveCSS("transform", "none");
    expect(await others()).toEqual(before);
    await page.mouse.move(1, 1);
    await expect.poll(() => frame(avatar)).toBe(idle);
    expect(await others()).toEqual(before);
  }

  await page.setViewportSize({ width: 1100, height: 700 });
  await capture(page, "sign-in-avatars.png");
  await signIn(page);
  await createBot(page, "Neighbor");
  const name = "Pointer assistant";
  await createBot(page, name, "Blue");
  const listAvatar = page.getByRole("navigation", { name: "Bots" }).getByRole("link", { name: new RegExp(name) }).locator("[data-shape]");
  await expect(listAvatar).toHaveCSS("width", "48px");
  const neighbor = page.getByRole("link", { name: /Neighbor/ }).locator("[data-shape]");
  const header = page.getByRole("button", { name: `Schedules for ${name}` });
  await header.click();
  const panelAvatar = page.getByRole("complementary", { name: "Schedules" }).locator("[data-shape]");
  await expect(panelAvatar).toHaveCSS("width", "88px");
  const center = page.getByRole("log").locator("[data-shape]");
  await checkMovement(listAvatar, [neighbor, center, panelAvatar]);
  await checkMovement(panelAvatar, [neighbor, center, listAvatar]);
  await checkMovement(center, [neighbor, listAvatar, panelAvatar]);
  await expect(header.locator("[data-shape] > div")).toHaveCSS("transform", "none");
  await capture(page, "sidebar-avatar.png");

  // With normal motion the face should turn horizontally and vertically inside its fixed box.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const box = (await panelAvatar.boundingBox())!;
  const eyes = () => panelAvatar.locator("canvas").evaluate((canvas: HTMLCanvasElement) => {
    const { width, height } = canvas;
    const { data } = canvas.getContext("2d")!.getImageData(0, 0, width, height);
    let x = 0, y = 0, count = 0;
    // The default bot has dark eyes on a blue body.
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 200 || data[i + 2] > 60) continue;
      x += (i / 4) % width;
      y += Math.floor(i / 4 / width);
      count++;
    }
    return { x: x / count + canvas.offsetLeft, y: y / count + canvas.offsetTop };
  });
  await page.mouse.move(box.x + 3, box.y + 3);
  await page.waitForTimeout(900); // Let the turn settle before sampling the first pose.
  const upperLeft = await eyes();
  await page.mouse.move(box.x + box.width - 3, box.y + box.height - 3);
  await expect.poll(async () => (await eyes()).x - upperLeft.x).toBeGreaterThan(5);
  await expect.poll(async () => (await eyes()).y - upperLeft.y).toBeGreaterThan(3);
  await expect(panelAvatar.locator(":scope > div")).toHaveCSS("transform", "none");
});

test("animated avatar materials, persistence, pointer gaze and run states", async ({ page }) => {
  test.setTimeout(240_000); // Software WebGL can be slower than a user’s GPU.
  await signIn(page);
  const name = "Research assistant";
  const nav = page.getByRole("navigation", { name: "Bots" });
  await nav.getByRole("button", {name:"New bot",exact:true}).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", {exact:true}).fill(name);
  await dialog.getByLabel("Instructions", {exact:false}).fill("Summarize information clearly and cite sources.");
  await dialog.getByRole("radio", {name:"Pink",exact:true}).click();
  await dialog.getByRole("radio", {name:"Cat",exact:true}).click();
  const preview = dialog.getByTestId("avatar-preview");
  const frame = () => preview.locator("canvas, svg").first().evaluate((element) => element instanceof HTMLCanvasElement ? element.toDataURL() : element.outerHTML);
  // Reduced motion removes idle bobbing, making the change from pointer gaze observable.
  async function checkPointer() {
    const box = (await preview.locator("[data-shape]").boundingBox())!;
    await page.mouse.move(box.x + 2, box.y + box.height / 2);
    await page.waitForTimeout(120); // Allow the material to paint the first gaze.
    const firstFrame = await frame();
    await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2);
    await expect.poll(frame).not.toBe(firstFrame);
  }
  await checkPointer();
  await dialog.getByRole("radio", {name:"Fluffy",exact:true}).click();
  await expect(dialog.getByRole("radio", {name:"Fluffy",exact:true})).toBeChecked();
  await expect(preview.locator('[data-shape="cat"][data-material="fluffy"] canvas')).toBeVisible();
  await checkPointer();
  await capture(page,"avatar-create.png");
  await dialog.getByRole("button",{name:"Create bot",exact:true}).click();
  await expect(page.getByRole("heading",{name,exact:true})).toBeVisible();
  await expect(nav.getByRole("link",{name:new RegExp(name)}).locator('[data-shape="cat"][data-material="fluffy"]')).toBeVisible();
  await createBot(page,"Daily planner");
  await nav.getByRole("link",{name:new RegExp(name)}).click();
  await expect(page.getByRole("heading",{name,exact:true})).toBeVisible();
  await capture(page,"avatar-picker.png");
  await editBot(page, name);
  await expect(dialog.getByRole("radio",{name:"Cat",exact:true})).toBeChecked();
  await expect(dialog.getByRole("radio",{name:"Pink",exact:true})).toBeChecked();
  await expect(dialog.getByRole("radio",{name:"Fluffy",exact:true})).toBeChecked();
  await dialog.getByRole("radio",{name:"Teal",exact:true}).click();
  await dialog.getByRole("radio",{name:"Rocket",exact:true}).click();
  await dialog.getByRole("radio",{name:"Glass",exact:true}).click();
  await expect(preview.locator('[data-shape="rocket"][data-material="glass"] canvas')).toBeVisible();
  await checkPointer();
  await capture(page,"avatar-editor.png");
  await dialog.getByRole("button",{name:"Save settings",exact:true}).click();
  await page.reload();
  await expect(nav.getByRole("link",{name:new RegExp(name)}).locator('[data-shape="rocket"][data-color="#14b3a5"][data-material="glass"]')).toBeVisible();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await send(page,"Hello, Bindu!");
  const thinking = page.locator('[data-testid="turn-activity"][data-activity-state="thinking"] [data-shape="rocket"][data-material="glass"]').locator("canvas, svg").first();
  await expect(thinking).toBeVisible();
  await expect(page.getByTestId("turn-activity")).toContainText(/Thinking|Getting ready/);
  await capture(page,"avatar-thinking.png");
  const working = page.locator('[data-shape="rocket"][data-state="working"][data-material="glass"]').locator("canvas, svg").first();
  await expect(working).toBeVisible();
  await expect(page.getByTestId("assistant-reply")).toHaveText("I received your message: Hello, Bindu!");
  await expect(page.getByTestId("turn-activity")).toHaveCount(0);
  await send(page,"/approve Review the demo draft");
  const approval=page.getByRole("region",{name:"Approval required"});
  await expect(approval).toBeVisible();
  await expect(page.locator('[data-shape="rocket"][data-state="waiting"]')).toBeVisible();
  const activity = page.getByTestId("turn-activity");
  const initialLook = await activity.getAttribute("data-look");
  await expect.poll(() => activity.getAttribute("data-look")).not.toBe(initialLook);
  await approval.getByRole("button",{name:"Deny"}).click();
  await expect(page.locator('[data-shape="rocket"][data-state="waiting"]')).toHaveCount(0);
});

test("desktop search shares the header with New bot and clears on Escape", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await signIn(page);
  await createBot(page, "Desktop assistant");
  const nav = page.getByRole("navigation", { name: "Bots" });
  const toggle = nav.getByRole("button", { name: "Search bots" });
  const add = nav.getByRole("button", { name: "New bot" });
  const search = nav.getByRole("searchbox");
  await expect(search).toBeHidden();
  const box = (await toggle.boundingBox())!;
  expect(box.y).toBeLessThan(30);
  expect(await add.boundingBox()).toMatchObject({ y: box.y, width: box.width, height: box.height });
  await capture(nav, "desktop-bots.png");
  await toggle.click();
  await expect(search).toBeFocused();
  await search.fill("missing-bot");
  await expect(nav.getByText("No matching bots")).toBeVisible();
  await search.press("Escape");
  await expect(toggle).toBeFocused();
  await expect(search).toBeHidden();
  await expect(nav.getByRole("link", { name: /Desktop assistant/ }).and(nav.locator('[aria-current="page"]'))).toBeVisible();
});

test.describe("mobile navigation", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  async function swipe(client: CDPSession, x: number, y: number, dx: number, dy: number) {
    await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (let i = 1; i <= 5; i++) {
      await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + dx * i / 5, y: y + dy * i / 5 }] });
    }
    await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }
  test("opening the mobile bot list checks for updates and protects hidden drafts", async ({ page, request }) => {
    const current = await request.get("/api/version");
    expect(current.headers()["cache-control"]).toContain("no-store");
    const { version } = await current.json();
    expect(version).toBeTruthy();
    let release = version;
    await page.route("**/api/version", route => release === "offline" ? route.abort() :
      route.fulfill({ json: { version: release } }));
    await signIn(page);
    await createBot(page, "Pocket planner");
    const chatUrl = page.url();
    const draft = page.getByRole("textbox", { name: "Message" });
    await draft.fill("Remember to pack");
    const openList = page.getByRole("button", { name: "Open navigation" });
    const nav = page.getByRole("navigation", { name: "Bots" });
    const update = nav.getByRole("button", { name: "Update Bindu" });
    const currentBot = nav.locator('a[aria-current="page"]');
    await expect(page.getByRole("button", { name: "Update Bindu" })).toHaveCount(0);

    release = "next-build";
    await openList.tap();
    await expect(update).toBeVisible();
    const apps = await nav.getByRole("button", { name: "Connections" }).boundingBox();
    expect(await update.boundingBox()).toMatchObject({ x: apps!.x + apps!.width + 12, y: apps!.y, width: 44 });
    await capture(page, "update-available.png");
    await nav.getByRole("button", {name:"Profile"}).tap();
    const banner = page.getByRole("menuitem", {name:/New update available/});
    await expect(banner).toBeVisible();
    await capture(page.getByRole("menu"), "profile-update.png");
    await banner.tap();
    await expect(page.getByRole("menu").getByRole("alert")).toContainText("Send or clear");
    await page.keyboard.press("Escape");
    await update.tap();
    await expect(page.getByRole("dialog")).toContainText("Send or clear");
    await page.getByRole("button", { name: "Got it" }).tap();
    await currentBot.tap();
    await expect(page.getByRole("button", { name: "Update Bindu" })).toHaveCount(0);
    await expect(draft).toHaveValue("Remember to pack");
    await draft.clear();
    await openList.tap();

    release = "offline";
    await update.tap();
    await expect(page.getByRole("dialog")).toContainText("Check your connection");
    await page.getByRole("button", { name: "Got it" }).tap();
    release = "next-build";
    await page.setViewportSize({ width: 1280, height: 800 });
    await capture(nav, "desktop-update.png");
    // The next document loads the current build and should no longer offer an update.
    page.once("framenavigated", () => { release = version; });
    await Promise.all([
      page.waitForResponse(response => release === version && response.url().endsWith("/api/version")),
      page.waitForEvent("domcontentloaded"),
      update.click(),
    ]);
    await expect(page).toHaveURL(chatUrl);
    await expect(nav).toBeVisible();
    await expect(update).toHaveCount(0);
  });

  test("swiping a message inward replies without opening the sidebar or schedules", async ({page}) => {
    await signIn(page);
    await createBot(page, "Gesture assistant");
    await send(page, "Choose a notebook");
    const assistant = page.getByTestId("assistant-reply");
    await expect(assistant).toHaveText("I received your message: Choose a notebook");
    const client = await page.context().newCDPSession(page);
    const draft = page.getByRole("textbox", {name:"Message"});
    const preview = page.getByRole("region", {name:"Replying to"});
    await draft.fill("Unsent draft");
    await draft.blur();
    const box = (await assistant.boundingBox())!;
    const x = box.x + 70, y = box.y + box.height / 2;
    await page.evaluate(() => {
      navigator.vibrate = pattern => {
        if (pattern !== 0) document.body.dataset.taps = String(Number(document.body.dataset.taps ?? 0) + 1);
        return true;
      };
    });
    await swipe(client, x, y, 30, 0);
    await swipe(client, x, y, 10, 100);
    await expect(preview).toHaveCount(0);
    await swipe(client, x, y, 110, 4);
    await expect(preview).toContainText("Gesture assistant");
    await expect(page.locator("body")).toHaveAttribute("data-taps", "1");
    await expect(page.getByRole("navigation", { name:"Bots" })).toBeHidden();
    await expect(draft).toBeFocused();
    await expect(draft).toHaveValue("Unsent draft");
    await capture(page, "swipe-reply.png");

    const user = (await page.locator(".is-user .chat-bubble").boundingBox())!;
    await swipe(client, user.x + user.width / 2, user.y + user.height / 2, -110, 0);
    await expect(preview).toContainText("You");
    await expect(preview).not.toContainText("Gesture assistant");
    await expect(page.locator("body")).toHaveAttribute("data-taps", "2");
    await expect(page.getByRole("complementary", {name:"Schedules"})).toBeHidden();
    await page.getByRole("button", {name:"Cancel reply"}).tap();
    await expect(draft).toHaveValue("Unsent draft");
  });

  test("swipe between chat and bot search, then dismiss apps", async ({ page }) => {
    const client = await page.context().newCDPSession(page);
    await signIn(page);
    await createBot(page, "Pocket assistant");
    const chatUrl = page.url();
    const nav = page.getByRole("navigation", { name: "Bots" });
    const draft = page.getByRole("textbox", { name: "Message" });
    await draft.fill("Unsent draft");
    await page.evaluate(() => {
      navigator.vibrate = (pattern) => {
        if (pattern !== 0) document.body.dataset.vibrated = "true";
        return true;
      };
    });
    await swipe(client, 70, 300, 5, 140);
    await expect(nav).toBeHidden();
    const details = page.getByRole("complementary", { name: "Schedules" });
    await swipe(client, 310, 300, -190, 0);
    await expect(details).toBeVisible();
    await expect(details.getByText("No schedules")).toBeVisible();
    await capture(details,"mobile-schedules.png");
    expect(await details.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
    await expect(draft).toBeHidden();
    await swipe(client, 40, 300, 200, 5);
    await expect(details).toBeHidden();
    await expect(nav).toBeHidden();
    await expect(draft).toHaveValue("Unsent draft");
    await page.getByRole("button", { name: "Schedules for Pocket assistant" }).tap();
    await details.getByRole("button", { name: "Close schedules" }).tap();
    await expect(draft).toHaveValue("Unsent draft");
    await swipe(client, 40, 300, 200, 5);
    await expect(nav).toBeVisible();
    await expect(page.locator("body")).toHaveAttribute("data-vibrated", "true");
    await expect(page).toHaveURL(chatUrl);
    expect((await nav.boundingBox())?.width).toBe(390);
    await expect(draft).toBeHidden();
    await capture(page, "mobile-bots.png");
    const pocket = nav.getByRole("link", { name: /Pocket assistant/ }).and(nav.locator('[aria-current="page"]'));
    await pocket.scrollIntoViewIfNeeded();
    const row = (await pocket.boundingBox())!;
    await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: row.x + 80, y: row.y + 20 }] });
    const edit = page.getByRole("menuitem", { name: "Edit bot" });
    await expect(edit).toBeVisible();
    await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await edit.tap();
    await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Pocket assistant");
    await page.keyboard.press("Escape");
    await expect(nav).toBeVisible();
    const search = nav.getByRole("searchbox");
    const profile = nav.getByRole("button", { name: "Profile" });
    const add = nav.getByRole("button", { name: "New bot" });
    expect(await profile.boundingBox()).toMatchObject({ x: 12, y: 12 });
    await expect(nav.getByRole("button", { name: "Close navigation" })).toHaveCount(0);
    expect(await add.boundingBox()).toMatchObject({ x: 334, y: 12 });
    const bottom = (await search.boundingBox())!;
    const inset = 390 - bottom.x - bottom.width;
    expect(inset).toBeGreaterThanOrEqual(24);
    expect(844 - bottom.y - bottom.height).toBeCloseTo(inset, 0);
    const apps = (await nav.getByRole("button", { name: "Connections" }).boundingBox())!;
    expect(apps.x).toBeCloseTo(inset, 0);
    expect(apps.y).toBe(bottom.y);
    await page.evaluate(() => { delete document.body.dataset.vibrated; });
    await profile.click();
    await expect(page.locator("body")).toHaveAttribute("data-vibrated", "true");
    await expect(page.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
    await page.keyboard.press("Escape");
    await search.fill("missing-bot");
    await expect(nav.getByText("No matching bots")).toBeVisible();
    await search.fill("POCKET");
    await page.evaluate(() => { delete document.body.dataset.vibrated; });
    await pocket.click();
    await expect(page.locator("body")).toHaveAttribute("data-vibrated", "true");
    const composer = (await page.locator(".composer").boundingBox())!;
    expect(composer.x).toBeCloseTo(inset, 0);
    expect(composer.height).toBeLessThanOrEqual(52);
    expect(844 - composer.y - composer.height).toBeCloseTo(inset, 0);
    await page.evaluate(() => { delete document.body.dataset.vibrated; });
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Attach images" }).tap();
    await (await chooser).setFiles([]);
    await expect(page.locator("body")).toHaveAttribute("data-vibrated", "true");
    await expect(draft).toHaveValue("Unsent draft");
    await page.getByRole("button", { name: "Open navigation" }).click();
    await nav.getByRole("button", { name: "Connections" }).click();
    const dialog = page.getByRole("dialog", { name: "Connect apps" });
    await expect(dialog.getByText(/Demo inbox/)).toBeVisible();
    await expect(dialog).toHaveCSS("transform", "none");
    await capture(page, "mobile-apps.png");
    const bounds = (await dialog.boundingBox())!;
    expect(bounds.width).toBe(390);
    expect(bounds.y + bounds.height).toBeCloseTo(844, 0);
    await swipe(client, 185, bounds.y + 20, 0, 125);
    await expect(dialog).toBeHidden();
    await swipe(client, 300, 340, -180, 0);
    await expect(draft).toHaveValue("Unsent draft");
  });
});

test("Gmail authorization, refresh and disconnect in the app dialog", async ({ page }) => {
  const gmail = { id: "test-gmail", app: "gmail" };
  const connectLink = "https://connect.composio.dev/authorize";
  await page.route("**/api/bindu/connections/apps", route => route.fulfill({json:[
    {slug:"gmail", name:"Gmail", categories:["email"], description:"Read and draft messages."},
  ]}));
  let pending = true;
  await page.route("**/api/bindu/connections", (route) => route.fulfill({
    json: [pending ? { ...gmail, status: "pending", connectLink } : { ...gmail, status: "connected" }],
  }));
  await page.route("**/api/bindu/connections/test-gmail/revoke", (route) =>
    route.fulfill({ json: { ...gmail, status: "revoked" } }));
  await signIn(page);
  await page.getByRole("button", { name: "Connections", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Connect apps" });
  await dialog.getByRole("searchbox").fill("Gmail");
  await expect(dialog.getByRole("link", { name: "Authorize Gmail" })).toHaveAttribute("href", connectLink);
  pending = false;
  await dialog.getByRole("button", { name: "Check connection" }).click();
  await expect(dialog.getByText("1 connected")).toBeVisible();
  await dialog.getByRole("button", { name: "Disconnect" }).click();
  await expect(dialog.getByRole("button", { name: "Connect Gmail" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("attach, paste, drop and reopen private chat images", async ({page}) => {
  await signIn(page);
  await createBot(page, "Photos");
  const input = page.locator('input[type="file"]');
  const image = {name:"sample.png",mimeType:"image/png",buffer:await page.screenshot()};
  await input.setInputFiles(Array(11).fill(image));
  await expect(page.getByRole("region", {name:"Chat with Photos"}).getByRole("alert")).toContainText("10 images");
  await input.setInputFiles(image);
  const box = page.getByRole("textbox",{name:"Message"});
  await box.evaluate((element,bytes) => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(bytes)],"paste.png",{type:"image/png"}));
    element.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));
  }, [...image.buffer]);
  await expect(page.getByLabel("Remove image 2")).toBeVisible();
  await box.evaluate((element,bytes) => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(bytes)],"drop.png",{type:"image/png"}));
    element.dispatchEvent(new DragEvent("drop",{dataTransfer:data,bubbles:true,cancelable:true}));
  }, [...image.buffer]);
  await page.getByLabel("Remove image 3").click();
  await page.getByRole("button",{name:"Send message"}).click();
  await expect(page.getByRole("img",{name:"Attachment 2"})).toBeVisible();
  await page.reload();
  await page.getByLabel("Open image 1").click();
  await expect(page.getByRole("dialog").getByRole("img",{name:"Attached image"})).toBeVisible();
});

test("profile settings show rolling usage on desktop and mobile", async ({page}) => {
  await signIn(page);
  await page.getByRole("button", {name:"Profile"}).click();
  await page.getByRole("menuitem", {name:/Weekly usage/}).click();
  await expect(page.getByText("No usage in the last 7 days.")).toBeVisible();
  await page.keyboard.press("Escape");
  const now = Date.now();
  await page.route("**/api/bindu/usage", route => route.fulfill({json:{
    percent:25, nextRecovery:now + 3600000,
    days:[8, 10, 24, 6, 30, 18, 4].map((weight, i) => ({end:now-(6-i)*86400000, percent:weight/4})),
    bots:[{id:"one", name:"Research", percent:18}, {id:"two", name:"Writer", percent:7}],
  }}));
  for (const width of [1280, 390]) {
    await page.setViewportSize({width, height:800});
    await page.getByRole("button", {name:"Profile"}).click();
    await expect(page.getByRole("menuitem", {name:/Weekly usage/})).toContainText("25% used");
    await capture(page.getByRole("menu"), "profile-" + width + ".png");
    await page.getByRole("menuitem", {name:"Settings"}).click();
    const dialog = page.getByRole("dialog", {name:"Settings"});
    const mobile = width < 768;
    if (!mobile) await expect(dialog.getByRole("tab", { name: "General" })).toHaveAttribute("aria-selected", "true");
    await dialog.getByRole(mobile ? "button" : "tab", { name: "Notifications" }).click();
    await expect(dialog.getByText(/Get alerts when/)).toBeVisible();
    await capture(dialog, "notifications-" + width + ".png");
    if (mobile) await dialog.getByRole("button", {name:"Back to settings"}).click();
    await dialog.getByRole(mobile ? "button" : "tab", { name: "Usage" }).click();
    const progress = dialog.getByRole("progressbar", {name:"Weekly usage"});
    await expect(progress).toHaveAttribute("aria-valuenow", "25");
    await expect(progress).toHaveAttribute("aria-valuemax", "100");
    await expect(dialog.getByText(/More usage available in 1h/)).toBeVisible();
    await expect(dialog.getByText("7.5%", {exact:true})).toBeVisible();
    expect(await dialog.ariaSnapshot()).not.toMatch(/tokens|4,000,000/i);
    await capture(dialog, "usage-" + width + ".png");
    await dialog.getByRole("button", {name:"By bot"}).click();
    await expect(dialog.getByText("Research")).toBeVisible();
    await expect(dialog.getByText("18%", {exact:true})).toBeVisible();
    await dialog.getByRole("button", {name:"By day"}).click();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }
});

test("a bot waiting for input leaves the other chat responsive when switching", async ({ page }) => {
  await signIn(page);
  await createBot(page, "Parallel writer");
  const writerUrl = page.url();
  await createBot(page, "Parallel researcher");
  const researcherUrl = page.url();
  const prompt = "Should I continue checking the sources?";
  await send(page, "/ask " + prompt);
  const question = page.getByRole("form", {name: "Answer question"});
  await expect(question.getByText(prompt)).toBeVisible();

  const nav = page.getByRole("navigation", {name: "Bots"});
  await nav.getByRole("link", {name: "Parallel writer", exact: true}).click();
  await expect(page).toHaveURL(writerUrl);
  await expect(page.getByRole("heading", {name: "Parallel writer", exact: true})).toBeVisible();
  await send(page, "Draft a quick hello");
  await expect(page.getByTestId("assistant-reply")).toHaveText("I received your message: Draft a quick hello");

  await nav.getByRole("link", {name: /^Parallel researcher/}).click();
  await expect(page).toHaveURL(researcherUrl);
  await expect(question.getByText(prompt)).toBeVisible();
  await question.getByRole("button", {name: "Yes", exact: true}).click();
  await expect(page.getByTestId("assistant-reply")).toHaveText("You chose Yes");
});

test("answer a pending question after reload and keep the response in the same turn", async ({ page }) => {
  await signIn(page);
  await createBot(page, "Questions");
  await send(page, "/ask Would you like a shorter summary?");
  const card = page.getByRole("form", { name: "Answer question" });
  await expect(card).toBeVisible();
  const resumed = page.waitForRequest("**/runs/*/events?cursor=*");
  await page.reload();
  await expect(card.getByText("Would you like a shorter summary?")).toBeVisible();
  expect(Number((await resumed).headers()["last-event-id"])).toBeGreaterThan(0);
  await capture(card, "question.png");
  const draft = page.getByRole("textbox", { name:"Message" });
  await draft.fill("Unsent draft");
  const yes = card.getByRole("button", { name:"Yes", exact:true });
  await yes.focus();
  await yes.press("ArrowDown");
  await expect(card.getByRole("button", { name:"No", exact:true })).toBeFocused();
  await page.keyboard.press("2");
  await expect(page.getByTestId("assistant-reply")).toHaveText("You chose No");
  await expect(draft).toHaveValue("Unsent draft");
  await page.reload();
  await expect(page.getByTestId("assistant-reply")).toHaveText("You chose No");
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(card).toHaveCount(0);
  await expect(page.getByRole("article").getByText("No", { exact:true })).toBeVisible();
});

test("multiple choices and typed answers work on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await createBot(page, "Choices");
  const card = page.getByRole("form", { name:"Answer question" });
  await send(page, "/ask many What should the daily briefing include?");
  const submit = card.getByRole("button", { name:"Submit answer" });
  await expect(submit).toBeDisabled();
  for (const name of ["Email","Calendar"]) {
    const choice = card.getByRole("button", { name });
    await choice.click();
    await expect(choice).toHaveAttribute("aria-pressed", "true");
  }
  await card.getByLabel("Custom answer").fill("Weather");
  await capture(card, "question-multiple.png");
  await submit.click();
  await expect(page.getByTestId("assistant-reply")).toHaveText("You chose Email, Calendar, Weather");
  await send(page, "/ask Continue?");
  await card.getByLabel("Custom answer").pressSequentially("Ask in 2 days");
  await card.getByLabel("Custom answer").press("Enter");
  await expect(page.getByTestId("assistant-reply").last()).toHaveText("You chose Ask in 2 days");
});

test("dictation inserts after stop, cancels locally and never sends", async ({page}) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      const source = context.createOscillator();
      const output = context.createMediaStreamDestination();
      const gain = context.createGain();
      gain.gain.value = 0.12;
      source.connect(gain).connect(output);
      source.start();
      return output.stream;
    };
  });
  await signIn(page);
  await createBot(page, "Dictation");
  const input = page.getByRole("textbox", {name:"Message"});
  const start = page.getByRole("button", {name:"Start dictation"});
  const stop = page.getByRole("button", {name:"Stop dictation"});
  let uploads = 0;
  page.on("request", req => { if (req.url().endsWith("/dictate")) uploads++; });
  await input.fill("Tomorrow");
  await capture(page.locator("form").filter({has:input}), "mic.png");
  await start.click();
  await expect(stop).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(start).toBeVisible();
  await expect(input).toHaveValue("Tomorrow");
  await input.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(0, 0));
  await start.click();
  await expect(stop).toBeVisible();
  await expect(page.getByRole("button", {name:"Send message"})).toBeDisabled();
  await expect(input).toHaveValue("Tomorrow");
  await page.waitForTimeout(850); // Capture several frames with the real MediaRecorder.
  await capture(page.locator("form").filter({has:stop}), "recording.png");
  expect(uploads).toBe(0);
  await stop.click();
  await expect(input).toHaveValue("Check my calendar Tomorrow");
  expect(uploads).toBe(1);
  await expect(input).toBeEditable();
  await expect(page.locator("article")).toHaveCount(0);
  await page.setViewportSize({width:360, height:780});
  await input.fill("");
  await start.click();
  await expect(stop).toBeInViewport();
  const cancel = page.getByRole("button", {name:"Cancel dictation"});
  await expect(cancel).toBeInViewport();
  expect(await stop.evaluate(button => button.closest("form")!.scrollWidth <= button.closest("form")!.clientWidth)).toBe(true);
  await cancel.click();
  await expect(input).toHaveValue("");
  expect(uploads).toBe(1);
  await input.fill("Keep my draft");
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("", "NotAllowedError"); };
  });
  await start.click();
  await expect(page.getByText("Allow microphone access to dictate.")).toBeVisible();
  await expect(input).toHaveValue("Keep my draft");
});

test("Doodle appearance and keyboard settings persist and leave the message draft intact", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("bindu-style", "brush"));
  await signIn(page, "Bob");
  await createBot(page, "Notebook");
  const selected = page.getByRole("link", { name: /Notebook/ });
  await expect(selected).toHaveAttribute("aria-current", "page");
  await expect(selected).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(page.locator("html")).toHaveAttribute("data-style", "doodle");
  await expect(page.locator("nav .bindu-mark")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Bindu", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Fly the paper plane" })).toBeHidden();
  await expect(page.locator("nav .landscape")).toHaveCSS("background-image", /doodle\.webp/);
  const draft = page.getByRole("textbox", { name: "Message" });
  const picker = page.getByRole("button", { name: /^Appearance:/ });
  await draft.fill("Keep this draft");
  for (const width of [1280, 768, 414, 375, 320]) {
    await page.setViewportSize({ width, height: 740 });
    await expect(draft).toBeInViewport();
    await expect(picker).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Send message" })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  await page.setViewportSize({width:1280, height:800});
  await page.getByRole("button", {name:"Profile"}).click();
  await page.getByRole("menuitem", {name:"Settings"}).click();
  const settings = page.getByRole("dialog", {name:"Settings"});
  await capture(page, "settings-general.png");
  await settings.getByRole("switch", {name:/Check spelling/}).click();
  await settings.getByRole("tab", {name:"Account"}).click();
  await expect(settings.getByText("Bob (demo)")).toBeVisible();
  await capture(settings, "settings-account.png");
  await settings.getByRole("tab", {name:"General"}).click();
  await settings.getByRole("switch", {name:/Send with/}).click();
  await settings.getByRole("button", {name:"View keyboard shortcuts"}).click();
  const shortcuts = page.getByRole("dialog", {name:"Keyboard shortcuts"});
  await expect(shortcuts.getByText("Send message").locator("..")).not.toContainText("or");
  await capture(shortcuts, "settings-shortcuts.png");
  await page.keyboard.press("Escape");
  await picker.click();
  await expect(page.getByRole("menuitemradio")).toHaveText(["Light", "Dark", "System"]);
  await page.getByRole("menuitemradio", { name: "Dark" }).click();
  await capture(settings, "settings-dark.png");
  await page.keyboard.press("Escape");
  await expect(draft).toHaveValue("Keep this draft");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-style", "doodle");
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  await expect(draft).toHaveAttribute("spellcheck", "false");
  await draft.fill("One");
  await draft.press("Enter");
  await expect(draft).toHaveValue("One\n");
  await draft.press("Shift+Enter");
  await expect(draft).toHaveValue("One\n\n");
  await draft.press("ControlOrMeta+Enter");
  await expect(page.getByTestId("assistant-reply").last()).toContainText("One");
  await page.keyboard.press("ControlOrMeta+,");
  await expect(picker).toHaveAccessibleName("Appearance: Dark");
  await settings.getByRole("switch", {name:/Send with/}).click();
  await page.keyboard.press("Escape");
  await draft.fill("Two");
  await draft.press("Enter");
  await expect(page.getByTestId("assistant-reply").last()).toContainText("Two");
});

test("the paper plane follows the dotted loop and returns without changing chats", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 920 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await signIn(page, "Bob");
  await createBot(page, "Air mail");
  const url = page.url();
  const flight = page.getByRole("button", { name: "Fly the paper plane" });
  const plane = flight.locator("svg > g");
  await flight.scrollIntoViewIfNeeded();
  const rest = (await plane.boundingBox())!;
  await flight.hover();
  await expect.poll(async () => (await plane.boundingBox())!.x).toBeLessThan(rest.x - 15);
  await expect(plane).toHaveCSS("offset-distance", "100%");
  await flight.press("Enter");
  await expect.poll(async () => (await plane.boundingBox())!.x).toBeLessThan(rest.x - 15);
  await expect(page).toHaveURL(url);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(flight).toBeHidden();
  await expect(page.locator("nav .landscape")).toHaveCSS("background-image", /doodle\.webp/);
});

test("inline connection survives reload, verifies the account and resumes the same run", async ({page}) => {
  await signIn(page, "Bob");
  await createBot(page, "App assistant");
  await send(page, "/connect demo");
  const button = page.getByRole("button", {name: "Connect demo inbox"});
  await expect(button).toBeEnabled();
  await page.reload();
  await button.click();
  await expect(page.getByRole("log").getByText("Demo inbox connected. Continuing your task.")).toBeVisible();
  await expect(page.locator("article[id^=run-]")).toHaveCount(1);
  await expect(button).toHaveCount(0);
});

test("browse product icons, filter apps and inspect connected accounts", async ({page}) => {
  const apps = [
    ["gmail","Gmail","email"],["googlecalendar","Google Calendar","calendar"],["googledrive","Google Drive","documents"],
    ["notion","Notion","notes"],["slack","Slack","team chat"],["linear","Linear","project management"],
    ["googlesheets","Google Sheets","spreadsheets"],["figma","Figma","images & design"]
  ].map(([slug,name,category]) => ({slug,name,categories:[category],description:"Find and organize your work in " + name}));
  let loads = 0;
  await page.route("**/api/bindu/connections/apps", route => {
    loads++;
    return route.fulfill({json:apps});
  });
  await page.route("**/api/bindu/connections", route => route.fulfill({json:[{id:"calendar",app:"googlecalendar",status:"connected"}]}));
  await signIn(page);
  await expect.poll(() => loads).toBe(1);
  await page.getByRole("button",{name:"Connections",exact:true}).click();
  const panel = page.getByRole("dialog",{name:"Connect apps"});
  await expect(panel.getByRole("button",{name:"1 connected"})).toBeVisible();
  await panel.getByRole("button",{name:"Close connections"}).click();
  await expect(panel).toBeHidden();
  await page.getByRole("button",{name:"Connections",exact:true}).click();
  await expect(panel.getByText("Loading apps…")).toHaveCount(0);
  await expect(panel.getByRole("button",{name:"1 connected"})).toBeVisible();
  expect(loads).toBe(1);
  await expect(panel.getByRole("heading",{name:"Popular apps"})).toBeVisible();
  await expect(panel.locator('img[src$="/art/apps/gmail.svg"]').first()).toBeVisible();
  await panel.getByRole("button",{name:"1 connected"}).click();
  await expect(panel.getByRole("button",{name:"Disconnect Google Calendar"})).toBeVisible();
  await panel.getByRole("button",{name:"Communication"}).click();
  await expect(panel.getByRole("button",{name:"Connect Gmail"})).toBeVisible();
  await panel.getByRole("searchbox").fill("slack");
  await expect(panel.getByText("Gmail")).toHaveCount(0);
  await expect(panel.getByRole("button",{name:"Connect Slack"})).toBeEnabled();
  await panel.getByRole("searchbox").fill("missing-app");
  await expect(panel.getByRole("status")).toHaveText("No matching apps.");
  await expect(panel.locator('[data-shape="magnifier"]')).toBeVisible();
  await panel.getByRole("searchbox").clear();
  await expect(panel.getByRole("button",{name:"Connect Slack"})).toBeVisible();
});

test("a chat card opens OAuth for the missing app and continues when both are connected", async ({page,context}) => {
  const apps = [{slug:"gmail",name:"Gmail"},{slug:"googlecalendar",name:"Google Calendar"}];
  const question = {id:"connect",apps,question:"Connect to continue",options:["Connected","Skip"],multiple:false};
  let authorized = false;
  const answers: unknown[] = [];
  await page.route("**/api/bindu/bots/*/history", route => route.fulfill({json:{runs:[{
    id:"briefing",botId:route.request().url().split("/").at(-2),createdAt:new Date().toISOString(),
    prompt:"Check my inbox and calendar for tomorrow’s meetings.",status:"waiting",
    events:[{id:1,runId:"briefing",type:"question",question}],
  }]}}));
  await page.route("**/runs/briefing/events?*", route => route.fulfill({contentType:"text/event-stream",body:": waiting\n\n"}));
  await page.route("**/runs/briefing/questions/connect", async route => {
    answers.push(route.request().postDataJSON());
    await route.fulfill({json:{}});
  });
  await page.route("**/api/bindu/connections?*", route => route.fulfill({json:[
    {app:"gmail",status:"connected",id:"inbox"},
    ...(authorized ? [{app:"googlecalendar",status:"connected",id:"calendar"}] : []),
  ]}));
  await page.route("**/api/bindu/connections/connect", route => {
    expect(route.request().postDataJSON()).toEqual({app:"googlecalendar"});
    return route.fulfill({json:{id:"calendar",app:"googlecalendar",status:"pending",connectLink:"https://connect.composio.dev/fixture"}});
  });
  await context.route("https://connect.composio.dev/fixture", route => route.fulfill({body:"Fixture consent"}));
  await signIn(page);
  await createBot(page, "Calendar assistant");
  const turn = page.locator("#run-briefing");
  await expect(turn.getByText("Connected",{exact:true})).toBeVisible();
  expect(answers).toEqual([]);
  await capture(turn.locator("section").filter({hasText:"Connect to continue"}),"app-chat.png");
  const popup = context.waitForEvent("page");
  await turn.getByRole("button",{name:"Connect Google Calendar"}).click();
  const tab = await popup;
  await expect(tab).toHaveURL("https://connect.composio.dev/fixture");
  authorized = true;
  await tab.close();
  await expect.poll(() => answers,{timeout:10000}).toEqual([{choices:["Connected"]}]);
});

test("review a single app action in Bindu after reload and send only the decision", async ({page}) => {
  const action = {app:"notion", connectionId:"notes", tool:"NOTION_CREATE_PAGE", version:"1",
    preview:JSON.stringify({title:"Morning brief",share_with:{notifyUsers:false,emails:["reader@example.com"]}},null,2)};
  const question = {id:"review",question:"Create page",apps:[{name:"Notion",slug:"notion"}],
    action,options:["Approve","Deny"],multiple:false};
  await page.route("**/api/bindu/bots/*/history", route => route.fulfill({json:{runs:[{
    id:"notes-run",botId:route.request().url().split("/").at(-2),createdAt:Date.now(),
    prompt:"Create a Notion page called Morning brief.",status:"waiting",
    events:[{id:1,runId:"notes-run",type:"question",question}],
  }]}}));
  await page.route("**/runs/notes-run/events?*", route => route.fulfill({contentType:"text/event-stream",body:": waiting\n\n"}));
  const replies: unknown[] = [];
  await page.route("**/runs/notes-run/questions/review", route => {
    replies.push(route.request().postDataJSON());
    return route.fulfill({json:{}});
  });
  await signIn(page);
  await createBot(page,"Notes assistant");
  const card = page.locator("#run-notes-run section").filter({hasText:"Needs approval"});
  await expect(card.getByText("Notion")).toBeVisible();
  await expect(card.getByRole("heading",{name:"Create page"})).toBeVisible();
  await page.reload();
  await expect(card.getByText("Morning brief")).toBeVisible();
  await expect(card.getByText("Share with")).toBeVisible();
  await expect(card.getByText("Notify Users")).toBeVisible();
  await expect(card.getByText("No",{exact:true})).toBeVisible();
  await expect(card.getByText("reader@example.com")).toBeVisible();
  await expect(card).not.toContainText("share_with");
  await expect(card.getByRole("button",{name:"Deny"})).toBeEnabled();
  await expect(card.getByRole("button")).toHaveCount(2);
  expect(replies).toEqual([]);
  await capture(card, "app-review.png");
  await card.getByRole("button",{name:"Approve"}).click();
  await expect.poll(() => replies).toEqual([{choices:["Approve"]}]);
});

test("Sheets approvals show the destination and reviewable rows in chat history", async ({page}) => {
  const title = "Mid-Jan Trip Options — Final Shortlist (from Bengaluru)";
  const values = [["Destination","Vibe","Visa","Flight time","Budget"], ["Bangkok","City","Exempt","4h",500],
    ["Bali","Beach","On arrival","7h",700], ["Hanoi","Culture","Online","5h",600], ["Colombo","Coast","","2h",0]];
  const spreadsheet = "sample_sheet-123";
  function review(id: string, question: string, args: object) {
    return {id,question,apps:[{name:"Google Sheets",slug:"googlesheets"}],options:["Approve","Deny"],multiple:false,
      action:{app:"googlesheets",connectionId:"sheets",tool:id,version:"1",preview:JSON.stringify(args,null,2)}};
  }
  const create = review("create","Create a Google Sheet",{title});
  const update = review("update","Batch update spreadsheet values",{spreadsheet_id:spreadsheet,ranges:[
    {sheet_name:"Shortlist",first_cell_location:"A1",values},
    {sheet_name:"Notes",first_cell_location:"B2",values:[["Prices per person"]]},
  ]});
  await page.route("**/api/bindu/bots/*/history", route => route.fulfill({json:{runs:[{
    id:"trips",botId:route.request().url().split("/").at(-2),createdAt:new Date().toISOString(),
    prompt:"Put the trip options in a spreadsheet.",status:"completed",
    events:[
      {id:1,runId:"trips",type:"question",question:create},
      {id:2,runId:"trips",type:"answer",questionId:create.id,answer:{choices:["Approve"]}},
      {id:3,runId:"trips",type:"question",question:update},
      {id:4,runId:"trips",type:"answer",questionId:update.id,answer:{choices:["Deny"]}},
    ],
  }]}}));
  await page.emulateMedia({colorScheme:"dark"});
  await signIn(page);
  await createBot(page,"Trip planner");
  const turn = page.locator("#run-trips");
  await expect(turn.getByText(title)).toBeVisible();
  await expect(turn.getByText("Approved")).toBeVisible();
  await expect(turn.getByText("Denied")).toBeVisible();
  await expect(turn.getByRole("link",{name:"Open spreadsheet"})).toHaveAttribute("href",`https://docs.google.com/spreadsheets/d/${spreadsheet}/edit`);
  await expect(turn).not.toContainText("spreadsheet_id");
  await expect(turn.getByText("Shortlist · Starting at A1")).toBeVisible();
  await expect(turn.getByText("Notes · Starting at B2")).toBeVisible();
  const table = turn.getByRole("table").first();
  await expect(table.getByRole("row")).toHaveCount(4);
  await expect(table.getByRole("cell",{name:"Destination"})).toBeVisible();
  await capture(turn,"sheets-approvals.png");
  await page.setViewportSize({width:375,height:800});
  await turn.getByRole("button",{name:"Show all 5 rows"}).click();
  await expect(table.getByRole("row")).toHaveCount(5);
  await expect(table.getByRole("row").last().getByRole("cell").last()).toHaveText("0");
  const card = turn.locator("section").filter({hasText:"Batch update"});
  await expect(turn.getByText("5 × 5")).toBeVisible();
  expect(await card.evaluate(el => el.scrollWidth === el.clientWidth && el.getBoundingClientRect().right <= window.innerWidth)).toBe(true);
  await capture(card,"sheets-approvals-mobile.png");
});

test("memory saved in one bot shows in Settings, can be edited, and can be turned off", async ({page}) => {
  await signIn(page);
  await createBot(page, "Memory one");
  await send(page, "/remember Prefers window seats");
  // Storage can outlive a failed local run, so an earlier save is also a pass.
  await expect(page.getByTestId("assistant-reply").getByText(/^(Saved: Prefers window seats|Already saved\.)$/)).toBeVisible();
  await page.getByRole("button", {name:"Profile"}).click();
  await page.getByRole("menuitem", {name:"Settings"}).click();
  const dialog = page.getByRole("dialog", {name:"Settings"});
  await dialog.getByRole("tab", {name:"Memory"}).click();
  const text = dialog.getByRole("textbox", {name:"Saved memories"});
  await expect(text).toHaveValue(/- Prefers window seats/);
  await capture(dialog, "memory.png");
  await text.fill((await text.inputValue()).replace("window seats", "aisle seats"));
  await dialog.getByRole("button", {name:"Save", exact:true}).click();
  await expect(dialog.getByText("Memory saved.")).toBeVisible();
  await page.keyboard.press("Escape");
  await createBot(page, "Memory two");
  await send(page, "/forget aisle seats");
  await expect(page.getByTestId("assistant-reply").getByText("Removed: Prefers aisle seats")).toBeVisible();
  await page.getByRole("button", {name:"Profile"}).click();
  await page.getByRole("menuitem", {name:"Settings"}).click();
  await dialog.getByRole("tab", {name:"Memory"}).click();
  await expect(text).not.toHaveValue(/aisle seats/);
  await dialog.getByRole("switch", {name:"Memory"}).click();
  await expect(dialog.getByRole("switch", {name:"Memory"})).toHaveAttribute("aria-checked", "false");
  await expect(text).toBeDisabled();
  await page.keyboard.press("Escape");
  await send(page, "/remember Anything");
  await expect(page.getByTestId("assistant-reply").getByText("Memory is turned off in Settings.")).toBeVisible();
  await page.getByRole("button", {name:"Profile"}).click();
  await page.getByRole("menuitem", {name:"Settings"}).click();
  await dialog.getByRole("tab", {name:"Memory"}).click();
  await dialog.getByRole("switch", {name:"Memory"}).click();
  await expect(dialog.getByRole("switch", {name:"Memory"})).toHaveAttribute("aria-checked", "true");
});

test("Assistant import accepts a partial roster in one paste and reports skipped items", async ({page, context}) => {
  await signIn(page);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const reply = JSON.stringify({format:"grok-bot-export", version:1, user_facts:["Prefers aisle seats", "Has a dog named Bruno"],
    bots:[{name:"Grok planner", memories:["Show train routes"], routines:[
      {name:"Morning plan", instruction:"Send my plan for the day.", schedule_cron:"0 8 * * *", timezone:"Asia/Kolkata"},
      {name:"Inbox", instruction:"Triage email.", trigger:"email"}]}, {name:"Grok coach"}]});
  await page.getByRole("button", {name:"Profile"}).click();
  await expect(page.getByRole("menuitem", {name:/Import|Keyboard shortcuts/})).toHaveCount(0);
  await page.getByRole("menuitem", {name:"Settings"}).click();
  const settings = page.getByRole("dialog", {name:"Settings"});
  await settings.getByRole("tab", {name:"Bots"}).click();
  await capture(settings, "settings-bots.png");
  await settings.getByRole("button", {name:"Import"}).click();
  const dialog = page.getByRole("dialog", {name:"Import from another assistant"});
  const submit = dialog.getByRole("button", {name:"Import", exact:true});
  const input = dialog.getByLabel(/Paste the reply/);
  await expect(submit).toBeDisabled();
  await dialog.getByRole("button", {name:"Copy"}).click();
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  expect(prompt).toContain("all my bots");
  expect(prompt).toContain("only assistant");
  expect(prompt).not.toMatch(/grok/i);
  await input.fill("hello there");
  await submit.click();
  await expect(dialog.getByRole("alert")).toContainText("Couldn’t find an export");
  await input.fill(reply);
  await expect(dialog.getByRole("checkbox")).toHaveCount(0);
  await submit.click();
  const outcome = dialog.getByRole("status");
  await expect(outcome).toContainText("2 imported");
  await expect(outcome).toContainText("1 imported");
  await expect(outcome).toContainText("1 skipped");
  await capture(dialog, "grok-result.png");
  await dialog.getByRole("button", {name:"Done"}).click();
  await settings.getByRole("tab", {name:"Memory"}).click();
  await expect(settings.getByRole("textbox", {name:"Saved memories"})).toHaveValue(/Prefers aisle seats \(imported\)/);
  await page.keyboard.press("Escape");
  const nav = page.getByRole("navigation", {name:"Bots"});
  await expect(nav.getByRole("link", {name:/Grok planner/})).toBeVisible();
  await expect(nav.getByRole("link", {name:/Grok coach/})).toBeVisible();
  await nav.getByRole("button", {name:"New bot", exact:true}).click();
  await page.getByRole("button", {name:"Import from another assistant"}).click();
  await input.fill(reply);
  await dialog.getByRole("switch", {name:/Import memory/}).click();
  await submit.click();
  await expect(outcome).toContainText("Nothing new");
  await expect(outcome).toContainText("2 skipped");
  await expect(outcome).toContainText("Off");
  await dialog.getByRole("button", {name:"Done"}).click();
  await page.getByRole("button", {name:"Profile"}).click();
  await page.getByRole("menuitem", {name:"Settings"}).click();
  await settings.getByRole("tab", {name:"Bots"}).click();
  await settings.getByRole("button", {name:"Import"}).click();
  await input.fill(JSON.stringify({format:"assistant-export",bots:[{name:"Study buddy",instructions:"Help me study."}]}));
  await submit.click();
  await expect(outcome).toContainText("1 imported");
  await expect(outcome).not.toContainText("Grok");
});

test("settings and import fit small screens and keep actions in reach", async ({page}) => {
  await signIn(page);
  for (const width of [1280, 768, 414, 375, 320]) {
    await page.setViewportSize({width, height:width === 320 ? 568 : 800});
    await page.getByRole("button", {name:"Profile"}).click();
    await page.getByRole("menuitem", {name:"Settings"}).click();
    const settings = page.getByRole("dialog", {name:"Settings"});
    const mobile = width < 768;
    if (mobile) {
      await expect(settings.getByRole("tablist")).toHaveCount(0);
      await expect(settings.getByRole("listitem")).toHaveCount(6);
      await expect(settings.getByRole("button", {name:"Notifications"})).toBeInViewport({ratio:1});
      await capture(settings, "settings-list-" + width + ".png");
      await settings.getByRole("button", {name:"General"}).click();
    }
    await expect(settings.getByRole("button", {name:/Appearance/})).toBeInViewport();
    await capture(settings, "general-" + width + ".png");
    for (const name of ["Account","Notifications","Memory","Usage","Bots"]) {
      if (mobile) await settings.getByRole("button", {name:"Back to settings"}).click();
      await settings.getByRole(mobile ? "button" : "tab", {name, exact:true}).click();
      await expect(settings.getByRole("heading", {name, exact:true}).first()).toBeVisible();
      if (mobile) await expect(settings.getByRole("listitem").filter({hasText:"General"})).toHaveCount(0);
      expect(await settings.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    if (mobile) await capture(settings, "bots-" + width + ".png");
    await settings.getByRole("button", {name:"Import"}).click();
    const dialog = page.getByRole("dialog", {name:"Import from another assistant"});
    await expect(dialog.getByRole("switch")).toBeVisible();
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(dialog.getByRole("button", {name:"Import", exact:true})).toBeInViewport({ratio:1});
    await capture(page, "grok-import-" + width + ".png");
    await dialog.getByRole("button", {name:"Cancel"}).click();
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();
  }
});

test("mobile chat options rename only the active bot and find matches across history pages", async ({page}) => {
  await page.setViewportSize({width:375,height:800});
  await signIn(page);
  await createBot(page, "Trip notes");
  const id = page.url().split("/").at(-1);
  const turn = (index: number, prompt: string, text: string) => ({
    id: String(index), botId: id, prompt, status:"completed", createdAt:new Date(index).toISOString(),
    events:[{id:index+1, runId:String(index), type:"text", text}],
  });
  await page.route(`**/bots/${id}/history*`, route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has("after")) return route.fulfill({json:{runs:[]}});
    if (params.has("before")) return route.fulfill({json:{runs:[turn(0, "Remember Kyoto", "The **Gion** district.")] }});
    return route.fulfill({json:{before:"1", runs:[
      ...Array.from({length:8}, (_,i) => turn(i+1, "Day " + (i+1), "Review the itinerary.")),
      turn(9, "How far is the station?", "About ten minutes from **Kyoto** station."),
    ]}});
  });
  await page.reload();
  const chat = page.getByRole("region", {name:"Chat with Trip notes"});
  await expect(chat).toBeVisible();
  const draft = page.getByRole("textbox", {name:"Message"});
  await draft.fill("Keep my draft");
  const options = page.getByRole("button", {name:"Chat options"});
  await options.click();
  await expect(page.getByRole("menuitem")).toHaveText(["Rename bot","Find in chat"]);
  await capture(page, "chat-options.png");
  await page.getByRole("menuitem", {name:"Rename bot"}).click();
  const rename = page.getByRole("dialog", {name:"Rename bot"});
  await expect(rename.getByRole("button", {name:"Rename"})).toBeDisabled();
  await rename.getByLabel("Bot name").fill("Japan trip");
  await capture(page, "chat-rename.png");
  const patchRequest = page.waitForRequest(req => req.method() === "PATCH" && req.url().endsWith("/bots/" + id));
  await rename.getByRole("button", {name:"Rename"}).click();
  expect((await patchRequest).postDataJSON()).toEqual({name:"Japan trip"});
  await expect(page.getByRole("heading", {name:"Japan trip"})).toBeVisible();
  await options.click();
  await page.getByRole("menuitem", {name:"Find in chat"}).click();
  const field = page.getByRole("searchbox", {name:"Find in chat"});
  await expect(field).toBeFocused();
  await field.fill("kyoto");
  const count = page.getByRole("search").getByRole("status");
  await expect(count).toHaveText("1/2");
  await expect.poll(() => page.evaluate(() => CSS.highlights.get("chat-current")?.size)).toBe(1);
  await capture(page, "chat-find.png");
  await page.getByRole("button", {name:"Previous match"}).click();
  await expect(count).toHaveText("2/2");
  await expect(page.getByText("Remember Kyoto")).toBeInViewport();
  await page.getByRole("button", {name:"Next match"}).click();
  await expect(count).toHaveText("1/2");
  await field.fill("the gion");
  await expect(count).toHaveText("1/1");
  await field.fill("[absent]");
  await expect(count).toHaveText("No matches");
  await field.press("Escape");
  await expect(field).toHaveCount(0);
  await expect(draft).toHaveValue("Keep my draft");
  await page.setViewportSize({width:1280,height:800});
  await expect(options).toBeHidden();
  await page.keyboard.press("ControlOrMeta+f");
  await expect(field).toBeFocused();
  await field.fill("Kyoto");
  await expect(count).toHaveText("1/2");
  await field.press("Enter");
  await expect(count).toHaveText("2/2");
  await page.getByRole("button", {name:"Close find"}).click();
  await expect(draft).toHaveValue("Keep my draft");
  expect(await page.evaluate(() => CSS.highlights.has("chat-find"))).toBe(false);
});
