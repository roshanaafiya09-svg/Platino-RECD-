// Minor audit fixes on the web side: a signed-in person can change their own password; the vendor archive banner reports sites that stay assigned;
// the web app has a lint setup that runs unattended.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("change password: the screen stays open for a signed-in staff member, is linked from the sidebar, and returns them to their first module afterwards", () => {
  const guard = read("src/components/AuthGuard.tsx");
  assert.match(guard, /if \(pathname === "\/login" \|\| pathname === "\/customer\/portal"\) \{/, "staff are no longer bounced off /change-password");
  assert.match(guard, /if \(user\.mustChangePassword\) \{\s*if \(pathname !== "\/change-password"\) router\.push\("\/change-password"\)/, "the forced change still routes there");
  assert.match(guard, /if \(isLoginPage \|\| isCustomerPortal\) \{\s*return null;/, "and the page is rendered (inside the layout) for them");
  const nav = read("src/components/Nav.tsx");
  assert.match(nav, /href="\/change-password"[\s\S]*data-testid="nav-link-change-password"/);
  assert.match(nav, /user\.role\.key !== "customer"/, "customers do not get the link");
  const page = read("src/app/change-password/page.tsx");
  assert.match(page, /const forced = !!user\?\.mustChangePassword/);
  assert.match(page, /await refresh\(\);[\s\S]*router\.push\("\/login"\);/, "after a forced or a voluntary change the person is sent on");
  assert.match(page, /forced \? \(\s*<button[\s\S]*Cancel & Sign Out[\s\S]*data-testid="change-password-cancel"/, "forced: sign out; voluntary: a plain Cancel link");
});

test("vendor archive: the banner says how many sites are still assigned to the archived vendor", () => {
  const page = read("src/app/vendors/page.tsx");
  assert.match(page, /sitesStillAssignedCount/);
  assert.match(page, /data-testid="archive-sites-still-assigned"/);
});

test("web lint runs unattended (flat ESLint config, no interactive next lint wizard)", () => {
  assert.match(read("package.json"), /"lint": "eslint src test"/);
  assert.match(read("eslint.config.mjs"), /tseslint\.config/);
});

test("service report summary (detail and signing screens): 'RECD Item' replaces 'RECD model'; serial and DG leave the summary when Equipment details shows them", () => {
  for (const p of ["src/app/service-reports/[id]/page.tsx", "src/app/service-reports/[id]/sign/page.tsx"]) {
    const src = read(p);
    assert.match(src, /\["RECD Item", report\.unit\?\.model \?\? null\]/, p);
    assert.doesNotMatch(src, /\["RECD model"/, p);
    assert.match(src, /\.\.\.\(report\.equipment\s*\?\s*\[\]\s*:\s*\[\s*\["RECD serial number"[\s\S]*?\["DG",/, p + ": an older report without the block still shows them");
  }
});
