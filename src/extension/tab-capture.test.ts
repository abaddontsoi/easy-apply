import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeServerOrigin, stashCapturedJob, takeCapturedJob } from "./storage";
import { isRestrictedTabUrl, parseCapturedSnapshot } from "./tab-capture";

const JOBSDB_SPLIT_HTML = `
<h1 data-automation="job-detail-title">Product Operations Manager</h1>
<span data-automation="advertiser-name">Lumen Ledger</span>
<span data-automation="job-detail-location">Central</span>
<div data-automation="jobAdDetails">
  <p>Own the quarterly launch calendar for 1,200 teams and coordinate incident follow-ups across support and product.</p>
</div>
`;

describe("parseCapturedSnapshot", () => {
  it("rejects browser-internal URLs", () => {
    assert.equal(isRestrictedTabUrl("chrome://extensions"), true);
    assert.equal(isRestrictedTabUrl("chrome-extension://abcdefghijklmnopabcdefghijklmnop/desk.html"), true);
    assert.equal(isRestrictedTabUrl("https://hk.jobsdb.com/job/12345"), false);

    const outcome = parseCapturedSnapshot({
      url: "chrome://extensions",
      title: "Extensions",
      selection: "",
      html: "<html></html>",
      mainText: "",
    });
    assert.equal(outcome.ok, false);
  });

  it("reads JobsDB job details on both direct job URLs and search split-view URLs", () => {
    const splitView = parseCapturedSnapshot({
      url: "https://hk.jobsdb.com/product-operations-jobs?jobId=95749564",
      title: "Product Operations Jobs in Hong Kong - JobsDB",
      selection: "",
      html: JOBSDB_SPLIT_HTML,
      mainText: "",
    });
    assert.equal(splitView.ok, true);
    if (!splitView.ok) return;
    assert.equal(splitView.job.company, "Lumen Ledger");
    assert.equal(splitView.job.role, "Product Operations Manager");
    assert.match(splitView.job.text, /1,200 teams/);
    assert.match(splitView.job.text, /https:\/\/hk\.jobsdb\.com\/product-operations-jobs/);
  });

  it("extracts JobPosting JSON-LD on non-JobsDB career sites", () => {
    const html = `
      <html>
        <head>
          <title>Platform Operations Lead — Harbour Cloud</title>
          <script type="application/ld+json">${JSON.stringify({
            "@context": "https://schema.org",
            "@type": "JobPosting",
            title: "Platform Operations Lead",
            hiringOrganization: { "@type": "Organization", name: "Harbour Cloud" },
            description:
              "<p>Coordinate weekly product launches, maintain the risk log, and run customer onboarding workshops.</p>",
          })}</script>
        </head>
        <body></body>
      </html>
    `;
    const outcome = parseCapturedSnapshot({
      url: "https://careers.harbour.example/jobs/42#apply",
      title: "Platform Operations Lead — Harbour Cloud",
      selection: "",
      html,
      mainText: "",
    });
    assert.equal(outcome.ok, true);
    if (!outcome.ok) return;
    assert.equal(outcome.job.company, "Harbour Cloud");
    assert.equal(outcome.job.role, "Platform Operations Lead");
    assert.match(outcome.job.text, /Coordinate weekly product launches/);
    assert.doesNotMatch(outcome.job.text, /#apply/);
  });

  it("uses highlighted selection text when the user selected a job section", () => {
    const outcome = parseCapturedSnapshot({
      url: "https://boards.example.com/role/7",
      title: "Operations Lead | Northwind",
      selection: "Selected requirement: coordinate 30 client workshops a year and maintain a written risk log.",
      html: "<h1>Operations Lead</h1><p>Short</p>",
      mainText: "Short",
    });
    assert.equal(outcome.ok, true);
    if (!outcome.ok) return;
    assert.equal(outcome.job.role, "Operations Lead");
    assert.equal(outcome.job.company, "Northwind");
    assert.match(outcome.job.text, /Selected requirement: coordinate 30 client workshops/);
  });
});

describe("extension storage helpers", () => {
  it("accepts https origins and loopback http origins only", async () => {
    assert.equal(normalizeServerOrigin("https://cover-desk.up.railway.app/anything"), "https://cover-desk.up.railway.app");
    assert.equal(normalizeServerOrigin("http://127.0.0.1:4747/"), "http://127.0.0.1:4747");
    assert.equal(normalizeServerOrigin("http://localhost:4747"), "http://localhost:4747");
    assert.equal(normalizeServerOrigin("http://insecure.example.com"), null);
    assert.equal(normalizeServerOrigin("https://user:pass@example.com"), null);

    await stashCapturedJob({ company: "Lumen", role: "Ops", text: "Own the launch calendar for 1,200 teams." });
    const [first, second] = await Promise.all([takeCapturedJob(), takeCapturedJob()]);
    assert.deepEqual(first, { company: "Lumen", role: "Ops", text: "Own the launch calendar for 1,200 teams." });
    assert.equal(second, null);
    assert.equal(await takeCapturedJob(), null);
  });
});
