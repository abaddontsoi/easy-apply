import { triggerExtensionRefresh } from "@/extension/api-bridge";
import type { CaptureOutcome } from "@/extension/tab-capture";
import type { Provider } from "@/lib/draft";
import type { SelectedJob } from "@/lib/selected-job";

export function preferredCaptureProvider(providers: { grok: boolean; gemini: boolean }): Provider {
  return providers.grok || !providers.gemini ? "grok" : "gemini";
}

/** Ask the signed-in app to split raw apply-page text. A failed call still keeps that text. */
export async function structureCapturedJob(outcome: CaptureOutcome, provider: Provider): Promise<CaptureOutcome> {
  if (!outcome.ok || !outcome.needsStructure) return outcome;
  const raw = outcome.job.text;
  const fallback = presented(outcome.sourceUrl, "", "", raw);
  try {
    const response = await fetch("/api/jobs/structure", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: raw.slice(0, 20_000), provider }),
    });
    if (response.status === 401) triggerExtensionRefresh();
    const data = (await response.json().catch(() => null)) as {
      company?: unknown;
      role?: unknown;
      description?: unknown;
    } | null;
    if (!response.ok || !data) return { ok: true, sourceUrl: outcome.sourceUrl, job: fallback };
    const company = typeof data.company === "string" ? data.company : "";
    const role = typeof data.role === "string" ? data.role : "";
    const description = typeof data.description === "string" ? data.description.trim() : "";
    const body = description.length >= 40 ? description : raw;
    return { ok: true, sourceUrl: outcome.sourceUrl, job: presented(outcome.sourceUrl, company, role, body) };
  } catch {
    return { ok: true, sourceUrl: outcome.sourceUrl, job: fallback };
  }
}

function presented(url: string, company: string, role: string, body: string): SelectedJob {
  const head = [role.slice(0, 120), company.slice(0, 120), url].filter(Boolean);
  return {
    company: company.slice(0, 120),
    role: role.slice(0, 120),
    text: [...head, "", body].join("\n").trim().slice(0, 20_000),
  };
}
