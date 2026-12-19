/** Fixture accounts can already have bots when another test has used them. */
import { expect, type Page } from "@playwright/test";

export async function signIn(page: Page, user = "Alice") {
  await page.goto("/sign-in");
  await page.getByRole("button", { name: `Continue as ${user}` }).click();
  await finishSignIn(page);
}

export async function finishSignIn(page: Page) {
  const skip = page.locator(".welcome").getByRole("button", { name: "Skip", exact: true });
  const bots = page.getByRole("navigation", { name: "Bots" });
  await expect(skip.or(bots)).toBeVisible();
  if (await skip.isVisible()) await skip.click();
  await expect(bots).toBeVisible();
}
