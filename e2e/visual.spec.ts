import { expect, test } from "@playwright/test";

test.describe.configure({ mode: "serial" });

test("captures the instrument screens", async ({ page }) => {
  await page.goto("/");
  await page.waitForTimeout(1400);
  await page.screenshot({ path: "screenshots/pulse-idle.png" });

  await page.getByRole("button", { name: "Lab suite", exact: true }).click();
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByText("step 1 / 3", { exact: true })).toBeVisible();
  await page.waitForTimeout(650);
  await page.screenshot({ path: "screenshots/pulse-suite-running.png" });

  await expect(page.getByText("complete", { exact: true })).toBeVisible({ timeout: 90_000 });
  await page.locator('button[title="Reasoning trap"]').click();
  await page.waitForTimeout(350);
  await page.screenshot({ path: "screenshots/pulse-suite-complete.png" });

  await page.getByRole("button", { name: /Run history/ }).click();
  await expect(page.locator("table tbody tr").first()).toBeVisible();
  await page.getByRole("button", { name: "Pin run as baseline" }).first().click();
  await page.waitForTimeout(350);
  await page.screenshot({ path: "screenshots/pulse-history.png" });

  await page.getByRole("button", { name: /Server logs/ }).click();
  await expect(
    page.getByText(/llama_perf_slot_context_print|srv  update_slots|slot process_token/).first(),
  ).toBeVisible({ timeout: 10_000 });
  await page.screenshot({ path: "screenshots/pulse-logs.png" });
});
