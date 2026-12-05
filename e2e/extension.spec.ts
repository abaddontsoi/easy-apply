import path from "node:path";
import { chromium, expect, test } from "@playwright/test";

test("captures an active job tab in the Chrome Extension Side Panel and opens the full Desk", async () => {
  const extensionPath = path.resolve("dist-extension");
  const context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: true,
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
    ],
  });

  try {
    let worker = context.serviceWorkers()[0];
    if (!worker) {
      worker = await context.waitForEvent("serviceworker");
    }
    const extensionId = new URL(worker.url()).hostname;
    expect(extensionId).toBe("koamkbinagcjkoajmgfbdelohealfdpo");

    // Configure server origin to point at the E2E server (port 4749) and save sample résumé in full-tab Desk
    const deskPage = await context.newPage();
    await deskPage.goto(`chrome-extension://${extensionId}/desk.html#/settings`);
    await deskPage.getByLabel("函箋伺服器網址").fill("http://127.0.0.1:4749");
    await deskPage.getByRole("button", { name: "儲存網址" }).click();

    await expect(deskPage.getByRole("heading", { name: "設定", exact: true })).toBeVisible();
    await deskPage.getByRole("button", { name: "載入範例", exact: true }).click();
    await expect(deskPage.getByLabel("履歷文字")).toHaveValue(/Chloe Chan/);
    await expect(deskPage.getByText("範例文字會存進 Supabase")).toBeVisible();

    // Open a simulated career page with JobPosting JSON-LD and keep it active
    const jobPage = await context.newPage();
    await jobPage.route("http://127.0.0.1:4749/mock-job", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: `<!doctype html>
          <html>
            <head>
              <title>Operations Lead — Harbour Ledger</title>
              <script type="application/ld+json">${JSON.stringify({
                "@context": "https://schema.org",
                "@type": "JobPosting",
                title: "Operations Lead",
                hiringOrganization: { "@type": "Organization", name: "Harbour Ledger" },
                description:
                  "<p>Own the quarterly launch calendar across product and support, maintain a shared risk log, and run client workshops.</p>",
              })}</script>
            </head>
            <body><h1>Operations Lead</h1></body>
          </html>`,
      });
    });
    await jobPage.goto("http://127.0.0.1:4749/mock-job");

    // Open Side Panel in a second window or inspect capture via Side Panel while jobPage is active in a normal window
    const sidePanel = await context.newPage();
    await sidePanel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await expect(sidePanel.getByText("writer@example.com")).toBeVisible();

    // Bring jobPage to the front right before triggering captureActiveTabJob
    await jobPage.bringToFront();
    await sidePanel.getByRole("button", { name: "擷取目前分頁職缺" }).evaluate((btn: HTMLButtonElement) => btn.click());

    await sidePanel.bringToFront();
    await expect(sidePanel.locator("#sp-company")).toHaveValue("Harbour Ledger");
    await expect(sidePanel.locator("#sp-role")).toHaveValue("Operations Lead");
    await expect(sidePanel.locator("#sp-job")).toHaveValue(/quarterly launch calendar/);

    await sidePanel.getByRole("button", { name: "撰寫並儲存" }).click();
    await expect(sidePanel.getByText("結構草稿", { exact: true })).toBeVisible();
    await expect(sidePanel.locator("#sp-letter")).toHaveValue(/1,200 teams/);

    // Verify saved letter appears in the full-tab Extension Desk
    await deskPage.goto(`chrome-extension://${extensionId}/desk.html#/`);
    await deskPage.bringToFront();
    await expect(deskPage.getByRole("button", { name: /Operations Lead/ })).toBeVisible();
  } finally {
    await context.close();
  }
});
