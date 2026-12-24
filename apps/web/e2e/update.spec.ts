/** A visible app can regain focus or stay open across a release without switching tabs. */
import { expect, test } from "@playwright/test";
import { signIn } from "./sign-in";

test("checks for a release on window focus, page restore and while the app stays open", async ({ page, request }) => {
  const { version } = await (await request.get("/api/version")).json();
  let release = version;
  await page.clock.install();
  await page.route("**/api/version", route => route.fulfill({ json: { version: release } }));
  await Promise.all([page.waitForResponse("**/api/version"), signIn(page)]);
  const update = page.getByRole("button", { name: "Update Bindu" });
  await expect(update).toHaveCount(0);

  release = "new-release";
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(update).toBeVisible();

  release = version;
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await expect(update).toHaveCount(0);

  release = "another-release";
  await page.clock.fastForward(61_000);
  await expect(update).toBeVisible();
});

test("Settings can check for updates and report the result on mobile and desktop", async ({ page, request }) => {
  const { version } = await (await request.get("/api/version")).json();
  let release = version;
  await page.route("**/api/version", route => release === "offline" ? route.abort() :
    route.fulfill({ json: { version: release } }));
  await signIn(page);
  const settings = page.getByRole("dialog", { name: "Settings" });
  const check = settings.getByRole("button", { name: "Check for updates" });
  const update = settings.getByRole("button", { name: "Update Bindu" });

  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.getByRole("button", { name: "Profile" }).click();
    await page.getByRole("menuitem", { name: "Settings" }).click();
    if (width < 768) await settings.getByRole("button", { name: "General", exact: true }).click();
    else await expect(settings.getByRole("tab", { name: "General" })).toHaveAttribute("aria-selected", "true");
    await expect(settings.getByRole("heading", { name: "Updates", exact: true })).toBeVisible();

    await check.click();
    await expect(settings.getByRole("status")).toHaveText("Bindu is up to date.");
    await expect(update).toHaveCount(0);

    release = "offline";
    await check.click();
    await expect(settings.getByRole("alert")).toContainText("Check your connection");

    release = "next-build";
    await check.click();
    await expect(settings.getByRole("status")).toHaveText("An update is available.");
    await expect(update).toBeVisible();

    release = version;
    await check.click();
    await expect(settings.getByRole("status")).toHaveText("Bindu is up to date.");
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();
  }
});
