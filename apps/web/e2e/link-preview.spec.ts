import { expect, test } from "@playwright/test";

test.use({ javaScriptEnabled: false, userAgent: "WhatsApp/2.24" });

test("link crawlers can read the hero card without signing in or running JavaScript", async ({ page }) => {
  await page.goto("/");
  const image = new URL("/bindu-preview.png", process.env.BINDU_PUBLIC_ORIGIN || "https://bindu.mittalparth.dev");
  await expect(page.locator('head meta[property="og:image"]')).toHaveAttribute("content", image.href);
  await expect(page.locator('head meta[name="twitter:image"]')).toHaveAttribute("content", image.href);
  await expect(page.locator('head meta[name="twitter:card"]')).toHaveAttribute("content", "summary_large_image");
  await expect(page.locator('head meta[property="og:description"]')).toHaveAttribute("content", "Fast, open source Grok Bot alternative.");
  const response = await page.goto(image.pathname);
  expect(response?.headers()["content-type"]).toBe("image/png");
  await expect(page.locator("img")).toHaveJSProperty("naturalWidth", 1200);
  await expect(page.locator("img")).toHaveJSProperty("naturalHeight", 630);
});
