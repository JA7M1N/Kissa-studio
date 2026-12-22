/**
 * Anonymous Hook Checker -> sign up -> onboarding checklist progresses.
 * Needs a real Supabase (E2E_SUPABASE=1, see auth.spec.ts) and a working LLM key for the hook
 * check (E2E_LLM=1). Without Turnstile keys the captcha is skipped.
 */
import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

const enabled = process.env.E2E_SUPABASE === "1" && process.env.E2E_LLM === "1";
test.skip(!enabled, "E2E_SUPABASE=1 and E2E_LLM=1 not set");

const admin = () =>
  createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

test("hook check, sign up, then the checklist ticks off steps", async ({ page }) => {
  const stamp = Date.now();
  const started = Date.now();

  // 1. Anonymous hook check
  await page.goto("/hook-checker");
  await page.getByLabel("Episode script").fill("EXT. RAJGARH PALACE GATE - DAY\nVikram slaps Arjun.\nVIKRAM: Delivery boys peeche ke darwaaze se aate hain.\nA ring rolls out of the parcel.");
  await page.getByLabel("Episode number").fill("10");
  await page.getByRole("button", { name: "Check my hook" }).click();
  await expect(page).toHaveURL(/\/hook-checker\/r\//, { timeout: 60_000 });
  await expect(page.getByText("Top 3 fixes")).toBeVisible();

  // 2. Sign up from the CTA (magic link generated with the Admin API)
  const email = `hook+${stamp}@example.test`;
  await admin().auth.admin.createUser({ email, email_confirm: true });
  const base = test.info().project.use.baseURL!;
  const { data } = await admin().auth.admin.generateLink({ type: "magiclink", email, options: { redirectTo: `${base}/auth/callback?next=/onboarding/workspace` } });
  await page.goto(`/auth/callback?token_hash=${data.properties!.hashed_token}&type=magiclink&next=/onboarding/workspace`);
  await page.getByLabel("Studio name").fill(`Hook Films ${stamp}`);
  await page.getByLabel("Workspace URL").fill(`hook-${stamp}`);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page).toHaveURL(new RegExp(`/w/hook-${stamp}$`));

  // 3. Checklist: 0 done, then a platform profile from a preset ticks step 1
  const card = page.getByTestId("onboarding-card");
  await expect(card).toContainText("0 of 8 done");
  await card.getByRole("link", { name: "Next" }).click();
  await expect(page).toHaveURL(/settings\/platforms/);
  await page.getByLabel(/Short: 45 s/).check();
  await page.getByRole("button", { name: "Create profile" }).click();
  await expect(page.getByText("35–55 s × 80 eps")).toBeVisible();
  await page.goto(`/w/hook-${stamp}`);
  await expect(card.locator('[data-step="profile"]')).toHaveAttribute("data-done", "true");
  await expect(card).toContainText("1 of 8 done");

  // 4. Sample series opens a scored beat map
  await card.getByRole("button", { name: "Load sample series" }).click();
  await expect(page).toHaveURL(/\/beats$/, { timeout: 30_000 });

  test.info().annotations.push({ type: "elapsed_ms", description: String(Date.now() - started) });
});
