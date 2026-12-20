/** Explicit smoke against a recording-enabled AWS AgentCore Browser using synthetic session state. */
import { cleanupBrowserSmoke } from "./browser-smoke-cleanup.js";
import { withAgentBrowser } from "./automation.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { Browser } from "bedrock-agentcore/browser";
import { chromium } from "playwright";
import { visualRecordingEvents } from "./agentcore-recording.js";
import { createAgentCoreBrowser } from "./agentcore-browser.js";
import { FixtureStore, ProviderError } from "./store.js";

const region = process.env.AWS_REGION;
const identifier = process.env.BINDU_AGENTCORE_BROWSER_IDENTIFIER;
if (process.env.BINDU_AGENTCORE_SMOKE !== "1" || !region || !identifier) {
  throw new Error("Set BINDU_AGENTCORE_SMOKE=1, AWS_REGION and the required Browser and artifact settings");
}
const directory = await mkdtemp(join(tmpdir(), "bindu-"));
const store = new FixtureStore(directory);
const service = createAgentCoreBrowser(store);
const owner = `agentcore-smoke-${randomUUID()}`;
const homepage = "https://bindu.mittalparth.dev/";

async function open(run: string) {
  const session = await service.start(owner, run);
  const record = await store.read<{ awsId: string }>("agentcore-sessions", session.id);
  assert.ok(record);
  return { ...session, awsId: record.awsId };
}

async function signedConnection(sessionId: string) {
  const signer = new Browser({ region, identifier });
  signer.attachSession(sessionId);
  return signer.generateWebSocketUrl();
}

async function withBrowser(sessionId: string, use: (browser: Awaited<ReturnType<typeof chromium.connectOverCDP>>) => Promise<void>) {
  const { url, headers } = await signedConnection(sessionId);
  // Avoid printing Playwright transport diagnostics containing signed headers.
  const browser = await chromium.connectOverCDP(url, { headers, timeout: 8000 }).catch(() => {
    throw new Error("Smoke could not open the signed automation stream");
  });
  try { await use(browser); }
  finally { await browser.close().catch(() => {}); }
}

try {
  console.log("Starting isolated AgentCore session.");
  const first = await open("first-run");
  assert.equal((await service.start(owner, "first-run")).id, first.id);
  await assert.rejects(service.start(owner, "second-run"), { status: 409 });
  await assert.rejects(service.get("another-owner", first.id), { status: 404 });
  await withAgentBrowser(await signedConnection(first.awsId), async invoke => {
    await invoke("open", homepage);
    assert.ok(/Bindu/i.test(await invoke("snapshot")), "Expected Bindu on the public homepage");
  });
  console.log("agent-browser navigated the existing AgentCore session and read its accessibility tree.");
  await withBrowser(first.awsId, async browser => {
    const context = browser.contexts()[0];
    // AgentCore can leave a new-tab page open alongside the active tab.
    const page = context.pages().find(tab => tab.url() === homepage);
    assert.ok(page, `Missing Bindu tab among ${context.pages().length} pages`);
    // Exercise real browser input without submitting data to an external site.
    await page.setContent(`<label>City <input></label>
      <button onclick="this.textContent=document.querySelector('input').value">Preview</button>`);
    await context.addCookies([{ url: homepage, name: "bindu_smoke", value: "synthetic" }]);
  });
  await withAgentBrowser(await signedConnection(first.awsId), async invoke => {
    const tree = await invoke("snapshot", "-i");
    const city = /textbox "City".*?ref=(e\d+)/.exec(tree)?.[1];
    const preview = /button "Preview".*?ref=(e\d+)/.exec(tree)?.[1];
    assert.ok(city && preview, "Missing synthetic form references");
    await invoke("fill", "@" + city, "Mumbai");
    await invoke("click", "@" + preview);
    assert.ok((await invoke("snapshot")).includes('button "Mumbai"'), "Expected the filled city on the button");
  });
  console.log("agent-browser filled and clicked synthetic controls by accessibility reference.");
  assert.equal((await service.takeOver(owner, first.id)).status, "taken-over");
  await assert.rejects(service.liveView("another-owner", first.id), { status: 404 });
  const { url } = await service.liveView(owner, first.id);
  assert.equal(new URL(url).searchParams.get("X-Amz-Expires"), "60");
  await assert.rejects(service.screenshot(owner, first.id), { status: 409 });
  assert.equal((await service.handBack(owner, first.id)).status, "automating");
  await withAgentBrowser(await signedConnection(first.awsId), async invoke => {
    assert.ok((await invoke("snapshot")).includes('button "Mumbai"'), "Form state lost during hand-back");
  });
  console.log("agent-browser reattached to the same page after hand-back.");
  const image = await service.screenshot(owner, first.id);
  await assert.rejects(service.readArtifact("another-owner", image.id), { status: 404 });
  const content = await service.readArtifact(owner, image.id);
  assert.deepEqual([...content.bytes.subarray(0, 4)], [137, 80, 78, 71]);
  const { replay } = await service.close(owner, first.id);
  console.log("AgentCore session, owner checks, signed Live View grant, takeover, hand-back and private screenshot passed.");

  const second = await open("second-run");
  await withBrowser(second.awsId, async browser => {
    assert.equal((await browser.contexts()[0].cookies(homepage)).find(cookie => cookie.name === "bindu_smoke")?.value, "synthetic");
  });
  await service.close(owner, second.id);
  console.log("The second session restored the synthetic cookie from the saved profile.");

  await assert.rejects(service.readArtifact("another-owner", replay.id), { status: 404 });
  let recording: Awaited<ReturnType<typeof service.readArtifact>> | undefined;
  for (let attempt = 0; attempt < 20 && !recording; attempt++) {
    recording = await service.readArtifact(owner, replay.id).catch(error => {
      if (error instanceof ProviderError && error.status === 409) return undefined;
      throw error;
    });
    if (!recording) await wait(1500);
  }
  assert.ok(recording, "AgentCore did not deliver recording batches in time");
  const { batches } = JSON.parse(Buffer.from(recording.bytes).toString()) as { batches: string[] };
  assert.ok(batches.length > 0);
  const batch = await service.readArtifact(owner, replay.id, batches[0]);
  assert.deepEqual([...batch.bytes.subarray(0, 2)], [31, 139]);
  assert.ok(visualRecordingEvents(batch.bytes).some(event => event.type === 2), "Native batch did not contain a browser snapshot");
  console.log("Native recording batches contain replayable visual events and are readable by the owner in private S3.");
} finally {
  await service.shutdown();
  await cleanupBrowserSmoke(store, owner);
  await rm(directory, { recursive: true, force: true });
}
