import { expect, test } from "@playwright/test";

const LIVE_URL = process.env.MOSS_PULSE_LIVE_URL;
const PROMPT_PLACEHOLDER = "Ask the local model something precise…";

test.describe("live llama-server run", () => {
  test.skip(!LIVE_URL, "Set MOSS_PULSE_LIVE_URL to run against a live Moss Pulse + llama-server.");
  test.describe.configure({ mode: "serial" });

  test("single prompt completes without truncation and records throughput", async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto("/");
    await expect(page.getByText("Online", { exact: true })).toBeVisible({ timeout: 20_000 });

    await page.getByPlaceholder(PROMPT_PLACEHOLDER).fill(
      "Reply with a single sentence explaining why local inference TTFT matters.",
    );
    await page.getByLabel("Max tokens").fill("2048");
    await page.getByRole("button", { name: "Run", exact: true }).click();

    await expect(page.getByText("complete", { exact: true })).toBeVisible({ timeout: 150_000 });
    await expect(page.getByText("truncated", { exact: true })).toHaveCount(0);
    await expect(page.getByText(/No final answer tokens|token limit was reached/)).toHaveCount(0);
  });

  test("runs Core Lab v1 end-to-end against live llama-server without reasoning truncation", async ({ page }) => {
    test.setTimeout(300_000);
    await page.goto("/");
    await expect(page.getByText("Online", { exact: true })).toBeVisible({ timeout: 20_000 });

    await page.getByRole("button", { name: "Starter prompts", exact: true }).click();
    await expect(page.getByText("Core Lab v1", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Run", exact: true }).click();

    await expect(page.getByText("step 1 / 3", { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("complete", { exact: true })).toBeVisible({ timeout: 260_000 });

    await page.locator('button[title="Python CLI codegen"]').click();
    await expect(page.getByText("python block ok", { exact: true })).toBeVisible();
    await expect(page.getByText(/token limit was reached/)).toHaveCount(0);

    await page.locator('button[title="Reasoning trap"]').click();
    await expect(page.getByText("solution format ok", { exact: true })).toBeVisible();
    await expect(page.getByText(/A=/)).toBeVisible();

    await page.locator('button[title="Strict JSON tool call"]').click();
    await expect(page.getByText("valid JSON", { exact: true })).toBeVisible();
    await expect(page.getByText(/"create_ticket"/)).toBeVisible();
  });
});
