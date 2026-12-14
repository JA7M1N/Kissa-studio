/**
 * Sign up → create workspace → invite → accept.
 * Needs a real Supabase (local `supabase start` or a test project) because sign-in links come
 * from GoTrue. Set E2E_SUPABASE=1 plus NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.
 * Magic links are generated with the Admin API so no inbox is needed.
 */
import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

const enabled = process.env.E2E_SUPABASE === "1";
test.skip(!enabled, "E2E_SUPABASE=1 not set");

const admin = () =>
  createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  });

async function signIn(page: Page, email: string, next = "/w") {
  const base = test.info().project.use.baseURL!;
  const { data, error } = await admin().auth.admin.generateLink({
    type: "magiclink",
    email,
    options: { redirectTo: `${base}/auth/callback?next=${encodeURIComponent(next)}` },
  });
  if (error) throw error;
  const token = data.properties.hashed_token;
  await page.goto(`/auth/callback?token_hash=${token}&type=magiclink&next=${encodeURIComponent(next)}`);
}

test("owner creates a workspace, invites a writer who accepts", async ({ browser }) => {
  const stamp = Date.now();
  const ownerEmail = `owner+${stamp}@example.test`;
  const writerEmail = `writer+${stamp}@example.test`;
  await admin().auth.admin.createUser({ email: ownerEmail, email_confirm: true });
  await admin().auth.admin.createUser({ email: writerEmail, email_confirm: true });

  const owner = await (await browser.newContext()).newPage();
  await signIn(owner, ownerEmail);
  await expect(owner).toHaveURL(/\/onboarding\/workspace/);
  await owner.getByLabel("Studio name").fill(`E2E Films ${stamp}`);
  await owner.getByLabel("Workspace URL").fill(`e2e-${stamp}`);
  await owner.getByRole("button", { name: "Create workspace" }).click();
  await expect(owner).toHaveURL(new RegExp(`/w/e2e-${stamp}$`));

  await owner.goto(`/w/e2e-${stamp}/settings/members`);
  await owner.getByPlaceholder("name@studio.in").fill(writerEmail);
  await owner.getByRole("button", { name: "Invite" }).click();
  const link = await owner.locator("input[readonly]").inputValue();
  expect(link).toContain("/invite/");

  const writer = await (await browser.newContext()).newPage();
  const invitePath = new URL(link).pathname;
  await signIn(writer, writerEmail, invitePath);
  await writer.getByRole("button", { name: "Accept invite" }).click();
  await expect(writer).toHaveURL(new RegExp(`/w/e2e-${stamp}$`));

  // Writers can't open member or billing settings.
  await writer.goto(`/w/e2e-${stamp}/settings/billing`);
  await expect(writer.getByText("You don't have access to billing")).toBeVisible();
  const res = await writer.request.get(`/api/w/e2e-${stamp}/invites`);
  expect(res.status()).toBe(403);
});
