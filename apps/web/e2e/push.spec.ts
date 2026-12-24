/** Exercise real worker registration and display without an external push subscription. */
import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./sign-in";
import { createECDH } from "node:crypto";

async function openBots(page: Page) {
  await signIn(page, "Bob");
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
}

async function notifications(page: Page) {
  await page.getByRole("button", { name:"Profile" }).click();
  await expect(page.getByRole("menuitem", { name:"Notifications" })).toHaveCount(0);
  await page.getByRole("menuitem", { name:"Settings" }).click();
  await page.getByRole("dialog", {name:"Settings"}).getByRole(page.viewportSize()!.width < 768 ? "button" : "tab", {name:"Notifications"}).click();
}

test("install manifest, offline fallback and push display in Chromium", async ({ page, context, request }) => {
  await context.grantPermissions(["notifications"], {origin:"http://127.0.0.1:3010"});
  const session = await context.newCDPSession(page);
  let registrationId = "";
  session.on("ServiceWorker.workerRegistrationUpdated", ({registrations}) => {
    const app = registrations.find(item => !item.isDeleted && item.scopeURL.endsWith(":3010/"));
    if (app) registrationId = app.registrationId;
  });
  await session.send("ServiceWorker.enable");
  await openBots(page);
  const manifestUrl = await page.locator('link[rel=manifest]').getAttribute("href");
  const manifest = await (await request.get(manifestUrl!)).json();
  expect(manifest).toMatchObject({ display:"standalone", start_url:"/bots" });
  for (const icon of manifest.icons) expect((await request.get(icon.src)).ok()).toBe(true);
  await expect.poll(() => registrationId).not.toBe("");
  const botId = "12345678-1234-1234-1234-123456789abc";
  const [worker] = context.serviceWorkers();
  // Headless Chromium has no OS notification center. Capture its display boundary.
  await worker.evaluate(() => {
    self.registration.showNotification = async (title, options) => {
      self.displayed = [title,options.body,options.data.botId,options.badge,options.icon];
    };
  });
  await session.send("ServiceWorker.deliverPushMessage", {
    origin: new URL(page.url()).origin, registrationId,
    data: JSON.stringify({botId, title:"Chef", body:"Dal tadka tonight: soak the lentils first.", tag:"test"}),
  });
  await expect.poll(() => worker.evaluate(() => self.displayed)).toEqual(["Chef","Dal tadka tonight: soak the lentils first.",botId,"/bindu-badge.png","/bindu-192.png"]);
  const destination = await worker.evaluate(async botId => {
    let target = "";
    let done: Promise<unknown> | undefined;
    self.clients.openWindow = async url => { target = url; return null; };
    const click = Object.assign(new Event("notificationclick"), {
      notification: { data: { botId }, close() {} },
      waitUntil(value: Promise<unknown>) { done = value; },
    });
    self.dispatchEvent(click);
    await done;
    return target;
  }, botId);
  expect(destination).toBe(new URL("/bots/" + botId, page.url()).href);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("heading", {name:"Bindu is offline"})).toBeVisible();
  await context.setOffline(false);
  await page.getByText("Try again").click();
  await expect(page.getByRole("navigation", {name:"Bots"})).toBeVisible();
});

test("notification opt-in, reload, opt-out and sign-out are scoped to this browser", async ({ page, context }) => {
  await context.grantPermissions(["notifications"], {origin:"http://127.0.0.1:3010"});
  const key = createECDH("prime256v1").generateKeys().toString("base64url");
  const endpoint = "https://web.push.apple.com/fixture";
  const methods: string[] = [];
  await page.route("**/api/bindu/push", route => {
    const method = route.request().method();
    if (method === "GET") return route.fulfill({json:{publicKey:key}});
    expect(route.request().postDataJSON().endpoint).toBe(endpoint);
    methods.push(method);
    return route.fulfill({status:204});
  });
  await page.route("**/api/bindu/push/status", route => route.fulfill({json:{subscribed:methods.at(-1)==="POST"}}));
  await page.addInitScript(({ key, endpoint }) => {
    Object.defineProperty(Notification, "permission", {get: () => "granted"});
    Notification.requestPermission = async () => "granted";
    const subscription = {
      endpoint,
      options:{applicationServerKey: Uint8Array.from(atob(key.replace(/-/g,"+").replace(/_/g,"/")),ch=>ch.charCodeAt(0)).buffer},
      toJSON: () => ({endpoint}),
      unsubscribe: async () => { localStorage.removeItem("sub"); return true; },
    };
    Object.assign(PushManager.prototype, {
      getSubscription: async () => localStorage.getItem("sub") ? subscription : null,
      subscribe: async () => { localStorage.setItem("sub","yes"); return subscription; },
    });
  }, {key,endpoint});
  await page.route("**/api/bindu/bots", route => route.fulfill({json: []}));
  await page.goto("/sign-in");
  await page.getByRole("button", {name:"Continue as Bob"}).click();
  await page.getByRole("button", {name:"Continue", exact:true}).click();
  const enable = page.getByRole("button", { name:"Turn on notifications" });
  await expect(enable).toBeVisible();
  await enable.click();
  await expect(page.getByText("Enabled on this device")).toBeVisible();
  await page.getByRole("button", { name: "Skip" }).click();
  await expect(page.getByRole("navigation", { name: "Bots" })).toBeVisible();
  await page.reload();
  await notifications(page);
  await page.getByRole("button", { name:"Turn off notifications" }).click();
  await expect(enable).toBeVisible();
  await enable.click();
  await expect(page.getByText("Enabled on this device")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", {name:"Profile"}).click();
  await page.getByRole("menuitem", {name:"Sign out"}).click();
  await expect(page).toHaveURL("/");
  expect(methods).toEqual(["POST","DELETE","POST","DELETE"]);
});

for (const [device, agent, instruction] of [
  ["Mac Safari", "Macintosh Safari/605.1", "Choose Add to Dock"],
  ["desktop Chrome", "Macintosh Chrome/133 Safari/537.36", "Click the install icon"],
  ["desktop Edge", "Windows Chrome/133 Safari/537.36 Edg/133", "Click the install icon"],
  ["iPad with desktop browsing", "Macintosh Safari/605.1", "Tap Share in your browser"],
]) {
  test(`installation steps match ${device}`, async ({ page }) => {
    await page.route("**/api/bindu/bots", route => route.fulfill({ json: [] }));
    await page.addInitScript(({ agent, device }) => {
      Object.defineProperty(navigator, "userAgent", { value: agent });
      Object.defineProperty(navigator, "platform", { value: "MacIntel" });
      Object.defineProperty(navigator, "maxTouchPoints", { value: device.startsWith("iPad") ? 5 : 0 });
    }, { agent, device });
    await page.goto("/sign-in");
    await page.getByRole("button", { name: "Continue as Alice" }).click();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page.getByRole("list", { name: "Installation steps" })).toContainText(instruction);
  });
}

test("iPhone browser users get Home Screen instructions before opting in", async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  await page.addInitScript(() => Object.defineProperty(navigator, "userAgent", {value:"iPhone"}));
  await openBots(page);
  await notifications(page);
  await expect(page.getByText(/Add to Home Screen/)).toBeVisible();
  await expect(page.getByText(/Safari/)).toHaveCount(0);
  await expect(page.getByRole("button", {name:"Turn on notifications"})).toHaveCount(0);
});

test("Android setup waits for a tap and leaves chat accessible after denial", async ({ page }) => {
  await page.setViewportSize({width: 375, height: 800});
  await page.route("**/api/bindu/bots", route => route.fulfill({json: []}));
  await page.route("**/api/bindu/push", route => route.fulfill({json: {publicKey: "fixture"}}));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", {value: "Android"});
    Object.defineProperty(Notification, "permission", {value: "default"});
    PushManager.prototype.getSubscription = async () => {
      document.body.dataset.lookedUp = "yes";
      return null;
    };
    Notification.requestPermission = async () => {
      document.body.dataset.prompted = "yes";
      return "denied";
    };
  });
  await page.goto("/sign-in");
  await page.getByRole("button", {name:"Continue as Bob"}).click();
  await page.getByRole("button", {name:"Continue", exact:true}).click();
  await expect(page.getByText("Add to Home screen", {exact:true})).toBeVisible();
  const enable = page.getByRole("button", {name:"Turn on notifications"});
  await expect(enable).toBeVisible();
  await expect(page.locator("body")).not.toHaveAttribute("data-prompted", "yes");
  await expect(page.locator("body")).not.toHaveAttribute("data-looked-up", "yes");
  await enable.click();
  await expect(page.getByRole("status")).toContainText("Notifications are blocked");
  await page.getByRole("button", {name:"Skip"}).click();
  await expect(page.getByRole("navigation", {name:"Bots"})).toBeVisible();
});

test("installed iOS opens directly to notification setup once", async ({ page }) => {
  await page.route("**/api/bindu/push", route => route.fulfill({json: {publicKey: "fixture"}}));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", {value:"iPhone"});
    Object.defineProperty(navigator, "standalone", {value:true});
    Object.defineProperty(Notification, "permission", {value:"default"});
  });
  await page.goto("/sign-in");
  await page.getByRole("button", {name:"Continue as Alice"}).click();
  await expect(page.getByRole("button", {name:"Turn on notifications"})).toBeVisible();
  await expect(page.getByText(/Add to Home Screen/)).toHaveCount(0);
  await page.getByRole("button", {name:"Skip"}).click();
  await page.reload();
  await expect(page.getByRole("navigation", {name:"Bots"})).toBeVisible();
});
