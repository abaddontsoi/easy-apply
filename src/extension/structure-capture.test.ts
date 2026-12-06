import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { structureCapturedJob } from "./structure-capture";
import type { CaptureOutcome } from "./tab-capture";

const RAW =
  "Application Developer\nHarbour Cloud\nOwn the payments ledger, mentor four engineers, and ship the due diligence research platform used by client teams.";

const originalFetch = globalThis.fetch;

describe("structureCapturedJob", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("fills the desk fields from a grounded structure response", async () => {
    const calls: { url: string; body: string }[] = [];
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), body: String(init?.body ?? "") });
      return Response.json({
        company: "Harbour Cloud",
        role: "Application Developer",
        description:
          "Own the payments ledger, mentor four engineers, and ship the due diligence research platform used by client teams.",
      });
    }) as typeof fetch;
    const outcome = await structureCapturedJob(applyOutcome(), "grok");
    assert.equal(outcome.ok, true);
    if (!outcome.ok) return;
    assert.notEqual(outcome.needsStructure, true);
    assert.equal(outcome.job.company, "Harbour Cloud");
    assert.equal(outcome.job.role, "Application Developer");
    assert.match(outcome.job.text, /due diligence research platform/);
    assert.match(outcome.job.text, /https:\/\/hk\.jobsdb\.com\/job\/95780765\/apply/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.url, "/api/jobs/structure");
    assert.match(calls[0]?.body ?? "", /"provider":"grok"/);
  });

  it("keeps the raw slideover text when the model leaves the description empty", async () => {
    globalThis.fetch = (async () => Response.json({ company: "", role: "", description: "" })) as typeof fetch;
    const outcome = await structureCapturedJob(applyOutcome(), "gemini");
    assert.equal(outcome.ok, true);
    if (!outcome.ok) return;
    assert.equal(outcome.job.company, "");
    assert.equal(outcome.job.role, "");
    assert.match(outcome.job.text, /due diligence research platform/);
  });

  it("does not call the model for a job detail page that is already structured", async () => {
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return Response.json({});
    }) as typeof fetch;
    const ready: CaptureOutcome = {
      ok: true,
      sourceUrl: "https://hk.jobsdb.com/job/95780765",
      job: { company: "Harbour Cloud", role: "Application Developer", text: RAW },
    };
    const outcome = await structureCapturedJob(ready, "grok");
    assert.equal(called, false);
    assert.deepEqual(outcome, ready);
  });
});

function applyOutcome(): CaptureOutcome {
  return {
    ok: true,
    needsStructure: true,
    sourceUrl: "https://hk.jobsdb.com/job/95780765/apply",
    job: { company: "", role: "", text: RAW },
  };
}
