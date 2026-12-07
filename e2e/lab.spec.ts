import { expect, test } from "@playwright/test";

const PROMPT_PLACEHOLDER = "Ask the local model something precise…";

test.describe.configure({ mode: "serial" });

async function runCount(page: import("@playwright/test").Page): Promise<number> {
  const response = await page.request.get("/api/runs?limit=200");
  const body = (await response.json()) as { runs: unknown[] };
  return body.runs.length;
}

test("shows the model badge, telemetry and connection state", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("moss-demo-7b", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Online", { exact: true })).toBeVisible();
  await expect(page.getByText("Q4_K_M", { exact: true })).toBeVisible();
  await expect(page.getByText("chatml", { exact: true })).toBeVisible();
  await expect(page.getByText("Utilization", { exact: true })).toBeVisible();
  await expect(page.getByText("NVIDIA GeForce RTX 4090 (simulated)")).toBeVisible();
  await expect(page.getByText("CPU", { exact: true })).toBeVisible();
  await expect(page.getByText("RAM", { exact: true })).toBeVisible();
  await expect(page.getByText("Swap", { exact: true })).toBeVisible();
});

test("streams a single prompt, separates thinking, and saves the run", async ({ page }) => {
  const before = await runCount(page);
  await page.goto("/");
  await page.getByPlaceholder(PROMPT_PLACEHOLDER).fill("Explain the lab scanner freeze.");
  await page.getByLabel("Max tokens").fill("220");
  await page.getByRole("button", { name: "Run", exact: true }).click();

  await expect(page.getByText("complete", { exact: true })).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText(/Here is the short version/)).toBeVisible();

  const thinking = page.getByRole("button", { name: /Thinking/ });
  await expect(thinking).toBeVisible();
  await expect(thinking).toHaveAttribute("aria-expanded", "false");
  await thinking.click();
  await expect(page.getByText(/The request is short/)).toBeVisible();

  await expect.poll(() => runCount(page)).toBeGreaterThan(before);
});

test("runs the core lab suite across its three prompts", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Lab suite", exact: true }).click();
  await expect(page.getByText("Core Lab v1", { exact: true })).toBeVisible();
  await expect(page.getByText("Python CLI codegen", { exact: true })).toBeVisible();
  await expect(page.getByText("Reasoning trap", { exact: true })).toBeVisible();
  await expect(page.getByText("Strict JSON tool call", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByText("step 1 / 3", { exact: true })).toBeVisible();
  await expect(page.getByText("complete", { exact: true })).toBeVisible({ timeout: 90_000 });

  await page.locator('button[title="Python CLI codegen"]').click();
  await expect(page.getByText(/def main/)).toBeVisible();
  await expect(page.getByText("python block ok", { exact: true })).toBeVisible();

  await page.locator('button[title="Reasoning trap"]').click();
  await page.getByRole("button", { name: /Thinking/ }).click();
  await expect(page.getByText(/Clue 1 keeps Mara away/)).toBeVisible();
  await expect(page.getByText(/A=June\/fern; B=Kavi\/lichen; C=Mara\/moss/)).toBeVisible();
  await expect(page.getByText("solution format ok", { exact: true })).toBeVisible();

  await page.locator('button[title="Strict JSON tool call"]').click();
  await expect(page.getByText(/"name": "create_ticket"/)).toBeVisible();
  await expect(page.getByText("valid JSON", { exact: true })).toBeVisible();

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export lab card" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^moss-pulse-lab-core-lab-v1-\d{8}-\d{4}\.png$/);
  const clipboard = await page.evaluate(async () => navigator.clipboard.readText());
  expect(clipboard).toContain("core-lab-v1");
  expect(clipboard).toContain("Python CLI codegen");
  expect(clipboard).toContain("Reasoning trap");
  expect(clipboard).toContain("Strict JSON tool call");
});

test("surfaces token-limit truncation cleanly without misattributing output tokens", async ({ page }) => {
  await page.goto("/");
  await page.getByPlaceholder(PROMPT_PLACEHOLDER).fill("Explain the lab scanner freeze.");
  await page.getByLabel("Max tokens").fill("8");
  await page.getByRole("button", { name: "Run", exact: true }).click();

  await expect(page.getByText("complete", { exact: true })).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText("truncated", { exact: true })).toBeVisible();
  await expect(page.getByText(/8-token limit was reached while the model was still reasoning/)).toBeVisible();
  await expect(page.getByRole("button", { name: /Thinking/ })).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText("8 think · 0 out", { exact: true })).toHaveCount(2);
  await expect(page.getByText("8 think · 0 out", { exact: true }).first()).toBeVisible();
});

test("overrides suite max tokens from the lab suite panel", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Lab suite", exact: true }).click();
  await page.getByLabel("Suite max tokens override").fill("12");
  await page.getByRole("button", { name: "Run", exact: true }).click();

  await expect(page.getByText("complete", { exact: true })).toBeVisible({ timeout: 90_000 });
  await page.locator('button[title="Python CLI codegen"]').click();
  await expect(page.getByText(/12-token limit was reached while the model was still reasoning/)).toBeVisible();
});

test("stops a running suite cleanly", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Lab suite", exact: true }).click();
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByText("step 1 / 3", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByText("stopped", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Run", exact: true })).toBeEnabled();
});

test("exports a markdown table and a high-DPI PNG lab card", async ({ page }) => {
  await page.goto("/");
  await page.getByPlaceholder(PROMPT_PLACEHOLDER).fill("Explain the lab scanner freeze.");
  await page.getByLabel("Max tokens").fill("160");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByText("complete", { exact: true })).toBeVisible({ timeout: 45_000 });

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export lab card" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^moss-pulse-lab-single-\d{8}-\d{4}\.png$/);
  await download.saveAs("screenshots/lab-card.png");

  const clipboard = await page.evaluate(async () => navigator.clipboard.readText());
  expect(clipboard).toContain("Moss Pulse — Lab Card");
  expect(clipboard).toContain("| Step | Prompt eval tok/s | Decode tok/s | TTFT s | Thinking | Output |");
  expect(clipboard).toContain("mossaistudio.com/lab/");
});

test("pins a baseline, overlays the ghost pulse, and sorts history", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("tab", { name: /Run history/ }).click();
  await expect(page.locator("table tbody tr").first()).toBeVisible();

  await page.getByRole("button", { name: "Pin run as baseline" }).first().click();
  await expect(page.getByText(/Baseline ·/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Unpin baseline" }).first()).toBeVisible();

  const tgHeader = page.getByRole("columnheader", { name: /TG tok\/s/ });
  await tgHeader.getByRole("button").click();
  await expect(tgHeader).toHaveAttribute("aria-sort", "descending");

  await page.getByRole("button", { name: "Collapse" }).click();
  await page.getByPlaceholder(PROMPT_PLACEHOLDER).fill("Explain the lab scanner freeze once more.");
  await page.getByLabel("Max tokens").fill("140");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByText("complete", { exact: true })).toBeVisible({ timeout: 45_000 });

  const ghost = page.locator("polyline[stroke-dasharray]");
  await expect(ghost).toHaveAttribute("points", /\d/);
});

test("tails server logs from the drawer", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("tab", { name: /Server logs/ }).click();
  await expect(page.getByText("streaming", { exact: true }).first()).toBeVisible();
  await expect(
    page.getByText(/llama_perf_slot_context_print|srv  update_slots|slot process_token/).first(),
  ).toBeVisible({ timeout: 10_000 });
});

test("handles an offline llama-server and recovers", async ({ page }) => {
  await page.goto("/");
  const urlInput = page.getByLabel("llama-server URL");
  await urlInput.fill("http://127.0.0.1:18999");
  await urlInput.press("Enter");
  await expect(page.getByText("Offline", { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("No model reported by llama-server")).toBeVisible();

  await urlInput.fill("http://127.0.0.1:18080");
  await urlInput.press("Enter");
  await expect(page.getByText("Online", { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("moss-demo-7b", { exact: true }).first()).toBeVisible();
});

test("reconnects the telemetry stream after a dropped connection", async ({ page }) => {
  let blocked = true;
  await page.route("**/api/telemetry", (route) =>
    blocked ? route.abort("connectionrefused") : route.continue(),
  );

  await page.goto("/");
  await expect(page.getByText("telemetry stream offline", { exact: true })).toBeVisible({
    timeout: 10_000,
  });

  blocked = false;
  await expect(page.getByText("NVIDIA GeForce RTX 4090 (simulated)")).toBeVisible({
    timeout: 10_000,
  });
});

test("supports keyboard tab navigation and mobile viewport without overflow", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  await expect(page.getByLabel("llama-server URL")).toBeVisible();
  const hasHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(hasHorizontalOverflow).toBe(false);

  const logsTab = page.getByRole("tab", { name: /Server logs/ });
  const historyTab = page.getByRole("tab", { name: /Run history/ });
  await logsTab.click();
  await expect(logsTab).toHaveAttribute("aria-selected", "true");
  await logsTab.press("ArrowRight");
  await expect(historyTab).toHaveAttribute("aria-selected", "true");
  await expect(historyTab).toBeFocused();
  await historyTab.press("ArrowLeft");
  await expect(logsTab).toHaveAttribute("aria-selected", "true");
});

test("runs calibration benchmark with warmup, iterations, and summary stats", async ({ page }) => {
  const before = await runCount(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Benchmark", exact: true }).click();
  await expect(page.getByText("Standard benchmark", { exact: true })).toBeVisible();
  await page.getByLabel("Warmup").fill("1");
  await page.getByLabel("Iterations").fill("2");
  await page.getByLabel("Decode tok", { exact: true }).fill("16");
  await page.getByRole("button", { name: "Run", exact: true }).click();

  await expect(page.getByText("complete", { exact: true })).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText("Calibration summary", { exact: true })).toBeVisible();
  await expect(page.getByText("1 warmup · 2 runs", { exact: true })).toBeVisible();
  await expect(page.getByText("TPOT", { exact: true })).toBeVisible();

  await expect.poll(() => runCount(page)).toBe(before + 2);
});
