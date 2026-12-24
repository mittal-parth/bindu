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
