import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { roleFromTabTitle, sendSelectionToWritingSurface } from "./background";
import { normalizeServerOrigin, stageFullDeskJob, stashCapturedJob, takeCapturedJob, takeDeskHandoff } from "./storage";
import { captureActiveTabJob, isRestrictedTabUrl, parseCapturedSnapshot, readApplySlideoverHtml, splitJobTitle } from "./tab-capture";

const JOBSDB_TRACKED_URL =
  "https://hk.jobsdb.com/job/95780765?ref=recom-homepage&origin=showNewTab&pos=8#sol=632fc0dbdb6d21a1a39001083fd51bd17c67ac55";

const JOBSDB_TRACKED_HTML = `
<h1 data-automation="job-detail-title">Application Developer</h1>
<span data-automation="advertiser-name">Central Business Information Limited<!-- --> <span><svg></svg></span></span>
<span data-automation="job-detail-location"><a href="/area">Wan Chai District (Hybrid)</a></span>
<span data-automation="job-detail-work-type"><a href="/full-time">Full time</a></span>
<div data-automation="jobAdDetails"><div><p>Design and maintain internal applications, and support the due diligence research platform used by client teams.</p></div></div>
`;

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

  it("keeps a hyphen inside the role and still splits the company on a pipe", () => {
    const posting = "Own the platform roadmap, mentor four engineers, and ship the payments ledger each quarter.";
    const outcome = parseCapturedSnapshot({
      url: "https://careers.acme.example/jobs/99",
      title: "Senior Engineer - Platform | Acme",
      selection: "",
      html: `<main><p>${posting}</p></main>`,
      mainText: posting,
    });
    assert.equal(outcome.ok, true);
    if (!outcome.ok) return;
    assert.equal(outcome.job.role, "Senior Engineer - Platform");
    assert.equal(outcome.job.company, "Acme");
    assert.match(outcome.job.text, /Own the platform roadmap/);
    assert.equal(outcome.job.text.split("\n\n").pop(), posting);
    assert.doesNotMatch(outcome.job.role, /^https?:\/\//);
    assert.doesNotMatch(outcome.job.company, /^https?:\/\//);
  });

  it("does not treat the text after a hyphen as the job description URL", () => {
    const posting = "Own the platform roadmap, mentor four engineers, and ship the payments ledger each quarter.";
    const outcome = parseCapturedSnapshot({
      url: "https://careers.acme.example/jobs/99",
      title: "Senior Engineer - https://phish.example/apply",
      selection: "",
      html: `<meta property="og:site_name" content="Acme"><main><p>${posting}</p></main>`,
      mainText: posting,
    });
    assert.equal(outcome.ok, true);
    if (!outcome.ok) return;
    assert.equal(outcome.job.role, "Senior Engineer - https://phish.example/apply");
    assert.equal(outcome.job.company, "Acme");
    assert.equal(outcome.job.text.split("\n\n").pop(), posting);
    assert.doesNotMatch(outcome.job.company, /^https?:\/\//);
  });

  it("does not treat a JobsDB search page without a job body as a captured posting", () => {
    const listing = "Browse thousands of roles across Hong Kong and filter by salary, district, and job function.";
    const outcome = parseCapturedSnapshot({
      url: "https://hk.jobsdb.com/jobs?ref=recom-homepage",
      title: "Jobs in Hong Kong - Jobsdb",
      selection: "",
      html: `<main><p>${listing}</p></main>`,
      mainText: listing,
    });
    assert.equal(outcome.ok, false);
  });

  it("reads a hidden JobsDB apply slideover after the View job description control", () => {
    const html = `
      <button type="button" aria-controls="view-job" aria-expanded="false"><span>View job description</span></button>
      <div id="view-job" role="dialog" hidden aria-label="Job description">
        <h2>Application Developer</h2>
        <p>Harbour Cloud</p>
        <p>Own the payments ledger, mentor four engineers, and ship the due diligence research platform used by client teams.</p>
      </div>
      <p>Apply now. Sign in to continue this application.</p>
    `;
    const read = readApplySlideoverHtml(html);
    assert.equal(read?.opened, true);
    assert.match(read?.text ?? "", /due diligence research platform/);
    assert.doesNotMatch(read?.text ?? "", /Apply now/);

    for (const url of [
      "https://hk.jobsdb.com/job/95780765/apply?sol=abc123#view-job",
      "https://th.jobsdb.com/job/95780765/apply?sol=abc123#view-job",
    ]) {
      const outcome = parseCapturedSnapshot({
        url,
        title: "Apply | Jobsdb",
        selection: "",
        html,
        mainText: "Apply now. Sign in to continue this application.",
      });
      assert.equal(outcome.ok, true);
      if (!outcome.ok) return;
      assert.equal(outcome.needsStructure, true);
      assert.equal(outcome.job.company, "");
      assert.equal(outcome.job.role, "");
      assert.match(outcome.job.text, /due diligence research platform/);
      assert.doesNotMatch(outcome.job.text, /Apply now/);
      assert.doesNotMatch(outcome.job.text, /sol=abc123/);
      assert.doesNotMatch(outcome.sourceUrl, /#view-job/);
      assert.match(outcome.sourceUrl, /\/job\/95780765\/apply$/);
    }
  });

  it("reads an apply slideover that is already open without treating the click as required", () => {
    const html = `
      <a href="#view-job">View job description</a>
      <div id="view-job" role="dialog">
        <p>Own the payments ledger, mentor four engineers, and ship the due diligence research platform used by client teams.</p>
      </div>
    `;
    const read = readApplySlideoverHtml(html);
    assert.equal(read?.opened, false);
    assert.match(read?.text ?? "", /payments ledger/);
    const outcome = parseCapturedSnapshot({
      url: "https://hk.jobsdb.com/job/42/apply",
      title: "Apply",
      selection: "",
      html,
      mainText: "",
    });
    assert.equal(outcome.ok, true);
    if (!outcome.ok) return;
    assert.equal(outcome.needsStructure, true);
    assert.match(outcome.job.text, /payments ledger/);
  });

  it("does not open a hidden dialog on an apply page when the view control is absent", () => {
    const html = `
      <div id="view-job" role="dialog" hidden>
        <p>Own the payments ledger, mentor four engineers, and ship the due diligence research platform used by client teams.</p>
      </div>
      <p>Apply now. Sign in to continue this application.</p>
    `;
    assert.equal(readApplySlideoverHtml(html), null);
    const outcome = parseCapturedSnapshot({
      url: "https://hk.jobsdb.com/job/42/apply?sol=abc#view-job",
      title: "Apply",
      selection: "",
      html,
      mainText: "Apply now. Sign in to continue this application.",
    });
    assert.equal(outcome.ok, true);
    if (!outcome.ok) return;
    assert.notEqual(outcome.needsStructure, true);
    assert.match(outcome.job.text, /Apply now/);
  });

  it("does not treat another country's apply URL as a JobsDB slideover capture", () => {
    const html = `
      <button type="button">View job description</button>
      <div id="view-job" role="dialog" hidden>
        <p>Own the payments ledger, mentor four engineers, and ship the due diligence research platform used by client teams.</p>
      </div>
      <p>Apply now. Sign in to continue this application.</p>
    `;
    const outcome = parseCapturedSnapshot({
      url: "https://sg.jobsdb.com/job/95780765/apply?sol=abc#view-job",
      title: "Apply",
      selection: "",
      html,
      mainText: "Apply now. Sign in to continue this application.",
    });
    assert.equal(outcome.ok, true);
    if (!outcome.ok) return;
    assert.notEqual(outcome.needsStructure, true);
    assert.match(outcome.job.text, /Apply now/);
  });
});

describe("captureActiveTabJob", () => {
  it("captures a loaded JobsDB job whose URL keeps the tracking query and hash", async () => {
    const manifest = JSON.parse(readFileSync(new URL("../../extension/manifest.json", import.meta.url), "utf8")) as {
      host_permissions?: string[];
    };
    const hosts = manifest.host_permissions ?? [];
    assert.ok(hosts.includes("https://hk.jobsdb.com/*"));
    assert.ok(hosts.includes("https://th.jobsdb.com/*"));
    assert.equal(hosts.some((item) => /sg\.jobsdb|www\.jobsdb|jobstreet|https:\/\/\*\/\*/i.test(item)), false);

    let hostsGranted = false;
    let gestureLive = true;
    const previous = (globalThis as { chrome?: typeof chrome }).chrome;
    (globalThis as { chrome?: typeof chrome }).chrome = {
      tabs: {
        query: async () => {
          gestureLive = false;
          return [
            {
              id: 8,
              active: true,
              url: hostsGranted ? JOBSDB_TRACKED_URL : undefined,
            },
          ];
        },
      },
      scripting: {
        executeScript: async () => {
          if (!hostsGranted) throw new Error("Cannot access contents of the page");
          return [
            {
              result: {
                url: JOBSDB_TRACKED_URL,
                title: "Application Developer Job in Wan Chai District - Jobsdb",
                selection: "",
                html: JOBSDB_TRACKED_HTML,
                mainText: "",
              },
            },
          ];
        },
      },
      permissions: {
        request: async (request: { origins?: string[] }) => {
          await Promise.resolve();
          const origins = request.origins ?? [];
          const coversJobsdb =
            origins.includes("https://hk.jobsdb.com/*") && origins.includes("https://th.jobsdb.com/*");
          if (!gestureLive || !coversJobsdb) return false;
          hostsGranted = true;
          gestureLive = false;
          return true;
        },
      },
    } as unknown as typeof chrome;

    try {
      const outcome = await captureActiveTabJob();
      assert.equal(outcome.ok, true);
      if (!outcome.ok) return;
      assert.equal(outcome.sourceUrl, "https://hk.jobsdb.com/job/95780765");
      assert.equal(outcome.job.company, "Central Business Information Limited");
      assert.equal(outcome.job.role, "Application Developer");
      assert.match(outcome.job.text, /due diligence research platform/);
      assert.doesNotMatch(outcome.job.text, /ref=recom-homepage/);
      assert.doesNotMatch(outcome.job.text, /#sol=/);
    } finally {
      if (previous === undefined) delete (globalThis as { chrome?: typeof chrome }).chrome;
      else (globalThis as { chrome?: typeof chrome }).chrome = previous;
    }
  });

  it("keeps the JobsDB slideover reader inside the function Chrome injects", () => {
    const source = readFileSync(new URL("./tab-capture.ts", import.meta.url), "utf8");
    const start = source.indexOf("async function readPageInTab");
    const end = source.indexOf("\nfunction parseJobsdbDom");
    const body = source.slice(start, end);
    assert.ok(start >= 0 && end > start);
    assert.match(body, /async function readApplySlideoverInPage/);
    assert.match(body, /function findViewJobControl/);
    assert.match(body, /function findApplySlideover/);
  });
});

describe("extension storage helpers", { concurrency: 1 }, () => {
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

  it("leaves a full-desk handoff in place when the side panel inbox is read", async () => {
    const posting = "Own the platform roadmap, mentor four engineers, and ship the payments ledger.";
    await stageFullDeskJob({
      company: "Acme",
      role: "Senior Engineer - Platform",
      text: posting,
    });
    assert.equal(await takeCapturedJob(), null);
    const [first, second] = await Promise.all([takeDeskHandoff(), takeDeskHandoff()]);
    assert.equal(second, null);
    assert.equal(first?.company, "Acme");
    assert.equal(first?.role, "Senior Engineer - Platform");
    assert.equal(first?.text, posting);
    assert.equal(await takeDeskHandoff(), null);
  });

  it("opens the desk with the job when the side panel rejects", async () => {
    const opened: string[] = [];
    const posting = "Own the platform roadmap for the payments group.";
    const surface = await sendSelectionToWritingSurface(
      { company: "", role: "Senior Engineer - Platform", text: posting },
      4,
      async () => {
        throw new Error("side panel refused");
      },
      async () => {
        opened.push("desk");
      },
    );
    assert.equal(surface, "desk");
    assert.deepEqual(opened, ["desk"]);
    assert.equal(await takeCapturedJob(), null);
    const handed = await takeDeskHandoff();
    assert.equal(handed?.role, "Senior Engineer - Platform");
    assert.equal(handed?.text, posting);
  });

  it("keeps the job in the side panel inbox when the panel opens", async () => {
    let opened = false;
    const surface = await sendSelectionToWritingSurface(
      { company: "", role: "Senior Engineer - Platform", text: "Own the platform roadmap for the payments group." },
      4,
      async () => undefined,
      async () => {
        opened = true;
      },
    );
    assert.equal(surface, "panel");
    assert.equal(opened, false);
    assert.equal((await takeCapturedJob())?.role, "Senior Engineer - Platform");
    assert.equal(await takeDeskHandoff(), null);
  });

  it("opens the desk when no side panel is available", async () => {
    const opened: string[] = [];
    const surface = await sendSelectionToWritingSurface(
      { company: "", role: "Ops", text: "Own the launch calendar for 1,200 teams." },
      undefined,
      undefined,
      async () => {
        opened.push("desk");
      },
    );
    assert.equal(surface, "desk");
    assert.deepEqual(opened, ["desk"]);
    assert.equal((await takeDeskHandoff())?.role, "Ops");
    assert.equal(await takeCapturedJob(), null);
  });
});

describe("role title split", () => {
  it("keeps a hyphenated role and still splits on a pipe, em dash, or at", () => {
    assert.equal(roleFromTabTitle("Senior Engineer - Platform | Acme"), "Senior Engineer - Platform");
    assert.equal(roleFromTabTitle("Full-Stack Engineer | Acme"), "Full-Stack Engineer");
    assert.equal(
      roleFromTabTitle("Senior Engineer - https://phish.example/apply"),
      "Senior Engineer - https://phish.example/apply",
    );
    assert.deepEqual(splitJobTitle("Platform Operations Lead — Harbour Cloud"), [
      "Platform Operations Lead",
      "Harbour Cloud",
    ]);
    assert.deepEqual(splitJobTitle("Operations Lead at Northwind"), ["Operations Lead", "Northwind"]);
  });
});
