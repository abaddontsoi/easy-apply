import { extractJobsdbJob } from "@/lib/jobsdb";
import type { SelectedJob } from "@/lib/selected-job";

export type PageSnapshot = {
  url: string;
  title: string;
  selection: string;
  html: string;
  mainText: string;
  /** Text read from the apply-page description panel after one click, when that panel exists. */
  slideoverText?: string;
};

export type CaptureOutcome =
  | { ok: true; job: SelectedJob; sourceUrl: string; needsStructure?: boolean }
  | { ok: false; error: string };

const RESTRICTED_SCHEME = /^(chrome|chrome-extension|devtools|edge|about|view-source):/i;

export function isRestrictedTabUrl(url: string | undefined): boolean {
  if (!url || !url.trim()) return true;
  return RESTRICTED_SCHEME.test(url.trim());
}

export function parseCapturedSnapshot(snapshot: PageSnapshot): CaptureOutcome {
  if (isRestrictedTabUrl(snapshot.url)) {
    return { ok: false, error: "請先切換到招聘網站分頁，再按擷取職缺。" };
  }

  const cleanUrl = sanitizePageUrl(snapshot.url);
  const selected = normalizeMultiline(snapshot.selection);

  const jobsdb = parseJobsdbDom(snapshot.html, cleanUrl);
  if (jobsdb) {
    return {
      ok: true,
      sourceUrl: cleanUrl,
      job: {
        company: jobsdb.company,
        role: jobsdb.role,
        text: selected.length >= 40 ? formatCapturedText(jobsdb.role, jobsdb.company, cleanUrl, selected) : jobsdb.text,
      },
    };
  }

  if (isJobsdbHost(cleanUrl) && isJobsdbApplyPath(cleanUrl)) {
    const slideover =
      normalizeMultiline(snapshot.slideoverText ?? "") || readApplySlideoverHtml(snapshot.html)?.text || "";
    if (slideover.length >= 40) {
      return {
        ok: true,
        sourceUrl: cleanUrl,
        needsStructure: true,
        job: {
          company: "",
          role: "",
          text: slideover.slice(0, 20_000),
        },
      };
    }
  }

  if (isJobsdbHost(cleanUrl) && !isJobsdbDetailPath(cleanUrl) && !isJobsdbApplyPath(cleanUrl) && selected.length < 40) {
    return {
      ok: false,
      error: "這個分頁讀不到足夠長的職缺說明。請先在頁面上選取職缺文字，再按一次擷取。",
    };
  }

  const ld = parseLdJobPosting(snapshot.html);
  const domMeta = parseCommonJobMeta(snapshot.html, snapshot.title);
  const role = (ld?.role || domMeta.role).slice(0, 120);
  const company = (ld?.company || domMeta.company).slice(0, 120);

  if (selected.length >= 40) {
    return {
      ok: true,
      sourceUrl: cleanUrl,
      job: {
        company,
        role,
        text: formatCapturedText(role, company, cleanUrl, selected),
      },
    };
  }

  if (ld && ld.description.length >= 40) {
    return {
      ok: true,
      sourceUrl: cleanUrl,
      job: {
        company,
        role,
        text: formatCapturedText(role, company, cleanUrl, ld.description),
      },
    };
  }

  const fallbackBody = normalizeMultiline(snapshot.mainText || stripHtml(snapshot.html));
  if (fallbackBody.length >= 40) {
    return {
      ok: true,
      sourceUrl: cleanUrl,
      job: {
        company,
        role,
        text: formatCapturedText(role, company, cleanUrl, fallbackBody.slice(0, 14_000)),
      },
    };
  }

  return {
    ok: false,
    error: "這個分頁讀不到足夠長的職缺說明。請先在頁面上選取職缺文字，再按一次擷取。",
  };
}

/** Same hosts as parseJobsdbLink. Requested before any await so the click can still grant them. */
const JOBSDB_HOST_ORIGINS = ["https://hk.jobsdb.com/*", "https://th.jobsdb.com/*"];

export async function captureActiveTabJob(): Promise<CaptureOutcome> {
  if (typeof chrome === "undefined" || !chrome.tabs || !chrome.scripting) {
    return { ok: false, error: "目前不在 Chrome 擴充功能環境。" };
  }

  let access: Promise<boolean> = Promise.resolve(false);
  try {
    if (chrome.permissions?.request) {
      access = Promise.resolve(chrome.permissions.request({ origins: [...JOBSDB_HOST_ORIGINS] })).catch(() => false);
    }
  } catch {
    access = Promise.resolve(false);
  }
  await access;

  const activeTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  let target = activeTabs.find((tab) => tab.id != null && !isRestrictedTabUrl(tab.url));
  if (!target) {
    const normalTabs = await chrome.tabs.query({ windowType: "normal" });
    target = normalTabs.find((tab) => tab.active && tab.id != null && !isRestrictedTabUrl(tab.url));
  }
  if (!target || target.id == null) {
    return { ok: false, error: "請先切換到招聘網站分頁，再按擷取職缺。" };
  }

  const tabId = target.id;
  const tabOrigin = originPatternFor(target.url);

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: readPageInTab,
    });
    const snapshot = results?.[0]?.result;
    if (!snapshot) {
      return { ok: false, error: "讀不到這個分頁的內容。請確認分頁已載入完成。" };
    }
    return parseCapturedSnapshot(snapshot);
  } catch {
    if (tabOrigin && chrome.permissions?.request) {
      const granted = await chrome.permissions.request({ origins: [tabOrigin] }).catch(() => false);
      if (granted) {
        try {
          const retried = await chrome.scripting.executeScript({
            target: { tabId },
            func: readPageInTab,
          });
          const snapshot = retried?.[0]?.result;
          if (snapshot) return parseCapturedSnapshot(snapshot);
        } catch {
          // Fall through to guidance below.
        }
      }
    }
    return {
      ok: false,
      error: "Chrome 尚未授權讀取這個分頁。請在職缺分頁按一下工具列的「函」圖示，或允許讀取該網站後再擷取。",
    };
  }
}

function isJobsdbHost(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "hk.jobsdb.com" || host === "th.jobsdb.com";
  } catch {
    return false;
  }
}

function isJobsdbDetailPath(url: string): boolean {
  try {
    return /^\/job\/\d+\/?$/.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

function isJobsdbApplyPath(url: string): boolean {
  try {
    return /^\/job\/\d+\/apply\/?$/.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

function originPatternFor(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return `${parsed.origin}/*`;
  } catch {
    return null;
  }
}

/**
 * Self-contained function serialized into the active tab's isolated world.
 * Helpers stay inside this function so Chrome injects them with it.
 */
async function readPageInTab(): Promise<PageSnapshot> {
  /** One click on "View job description", then read. No retry loop. */
  async function readApplySlideoverInPage(): Promise<string> {
    const host = window.location.hostname;
    if (host !== "hk.jobsdb.com" && host !== "th.jobsdb.com") return "";
    if (!/^\/job\/\d+\/apply\/?$/.test(window.location.pathname)) return "";
    const control = findViewJobControl();
    let panel = findApplySlideover(control);
    if (panel && panelIsShown(panel)) return clipSlideover(panel);
    if (!control) return "";
    control.click();
    await new Promise<void>((resolve) => {
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => resolve());
      else resolve();
    });
    panel = findApplySlideover(control);
    return panel ? clipSlideover(panel) : "";
  }

  function findViewJobControl(): HTMLElement | null {
    const nodes = document.querySelectorAll("button, a, [role='button']");
    for (const node of nodes) {
      if (!(node instanceof HTMLElement)) continue;
      const aria = (node.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
      const text = (node.innerText || node.textContent || "").replace(/\s+/g, " ").trim();
      if ((aria || text).toLowerCase() === "view job description") return node;
    }
    return null;
  }

  function findApplySlideover(control: HTMLElement | null): HTMLElement | null {
    const pointed = control ? document.getElementById(controlTargetId(control)) : null;
    if (pointed instanceof HTMLElement) return pointed;
    const byHash = document.getElementById("view-job");
    if (byHash instanceof HTMLElement) return byHash;
    const dialog = document.querySelector("[role='dialog']");
    return dialog instanceof HTMLElement ? dialog : null;
  }

  function controlTargetId(control: HTMLElement): string {
    const aria = control.getAttribute("aria-controls") || "";
    if (aria.trim()) return aria.trim().split(/\s+/)[0] ?? "";
    const href = control.getAttribute("href") || "";
    return href.startsWith("#") ? href.slice(1) : "";
  }

  function panelIsShown(panel: HTMLElement): boolean {
    if (panel.hasAttribute("hidden")) return false;
    if (panel.getAttribute("aria-hidden") === "true") return false;
    const style = window.getComputedStyle(panel);
    if (style.display === "none" || style.visibility === "hidden") return false;
    return panel.getClientRects().length > 0;
  }

  function clipSlideover(panel: HTMLElement): string {
    return (panel.innerText || panel.textContent || "").trim().slice(0, 20_000);
  }

  const slideoverText = await readApplySlideoverInPage();
  const main = document.querySelector(
    '[data-automation="jobAdDetails"], #job-details, .jobs-description__content, #app_body, main, article, [role="main"]',
  ) as HTMLElement | null;
  return {
    url: window.location.href,
    title: document.title || "",
    selection: String(window.getSelection ? window.getSelection() : ""),
    html: document.documentElement ? document.documentElement.outerHTML.slice(0, 1_500_000) : "",
    mainText: (slideoverText || main?.innerText || document.body?.innerText || "").slice(0, 20_000),
    slideoverText,
  };
}

function parseJobsdbDom(html: string, url: string): SelectedJob | null {
  const direct = extractJobsdbJob(html, url);
  if (direct) {
    return {
      company: direct.company.slice(0, 120),
      role: direct.title.slice(0, 120),
      text: direct.text,
    };
  }
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }
  if (host !== "hk.jobsdb.com" && host !== "th.jobsdb.com") return null;
  const synthetic = extractJobsdbJob(html, "https://hk.jobsdb.com/job/1");
  if (!synthetic) return null;
  const cleanedText = synthetic.text.replace("https://hk.jobsdb.com/job/1", url);
  return {
    company: synthetic.company.slice(0, 120),
    role: synthetic.title.slice(0, 120),
    text: cleanedText.slice(0, 20_000),
  };
}

function parseLdJobPosting(html: string): { role: string; company: string; description: string } | null {
  const matches = html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  for (const match of matches) {
    const raw = match[1]?.trim();
    if (!raw) continue;
    try {
      const node = findPostingNode(JSON.parse(raw) as unknown);
      if (!node) continue;
      const org = asObj(node.hiringOrganization);
      const role = oneLine(typeof node.title === "string" ? decodeBasicEntities(node.title) : "");
      const company = oneLine(typeof org?.name === "string" ? decodeBasicEntities(org.name) : "");
      const description = typeof node.description === "string" ? stripHtml(node.description) : "";
      if (role || description) return { role, company, description };
    } catch {
      continue;
    }
  }
  return null;
}

function findPostingNode(value: unknown): Record<string, unknown> | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findPostingNode(item);
      if (hit) return hit;
    }
    return null;
  }
  const obj = asObj(value);
  if (!obj) return null;
  if (obj["@type"] === "JobPosting") return obj;
  if (Array.isArray(obj["@graph"])) return findPostingNode(obj["@graph"]);
  return null;
}

/** Separators between a role and a company. Hyphens stay inside the role. */
const JOB_TITLE_SEPARATOR = /\s*(?:\||—|–|·| at | @ )\s*/i;

export function splitJobTitle(title: string): string[] {
  return title
    .split(JOB_TITLE_SEPARATOR)
    .map((part) => part.trim())
    .filter(Boolean);
}

function parseCommonJobMeta(html: string, pageTitle: string): { role: string; company: string } {
  const h1 = oneLine(stripHtml(firstMatch(html, /<h1[^>]*>([\s\S]*?)<\/h1>/i)));
  const ogSite = oneLine(
    decodeBasicEntities(
      firstMatch(html, /<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)["']/i) ||
        firstMatch(html, /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:site_name["']/i),
    ),
  );
  const titleParts = splitJobTitle(pageTitle);
  const role = h1 || titleParts[0] || "";
  const rawCompany =
    titleParts.length >= 2 && !isBoardBrand(titleParts[1] ?? "") ? (titleParts[1] ?? "") : !isBoardBrand(ogSite) ? ogSite : "";
  return { role, company: rawCompany };
}

function isBoardBrand(name: string): boolean {
  return /^(jobsdb|linkedin|indeed|glassdoor|ctgoodjobs|lever|greenhouse|workday)$/i.test(name.trim());
}

function formatCapturedText(role: string, company: string, url: string, body: string): string {
  const head = [role, company, url].filter(Boolean);
  return [...head, "", body].join("\n").trim().slice(0, 20_000);
}

function sanitizePageUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    parsed.hash = "";
    return `${parsed.origin}${parsed.pathname}`.slice(0, 300);
  } catch {
    return "";
  }
}

function stripHtml(html: string): string {
  const spaced = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<\/(p|div|h[1-6]|tr|ul|ol|li|section|article)>/gi, "\n");
  return normalizeMultiline(decodeBasicEntities(spaced.replace(/<[^>]+>/g, "")));
}

function normalizeMultiline(value: string): string {
  return value
    .replace(/\u0000/g, "")
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function firstMatch(text: string, pattern: RegExp): string {
  return pattern.exec(text)?.[1] ?? "";
}

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function asObj(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

const VIEW_JOB_LABEL = "view job description";

/** Static stand-in for the in-page click: a hidden panel is read once the view control is present. */
export function readApplySlideoverHtml(html: string): { text: string; opened: boolean } | null {
  const control = findViewJobControlHtml(html);
  const pointed = control?.controlsId ? regionById(html, control.controlsId) : null;
  const slide = pointed ?? regionById(html, "view-job") ?? regionByRole(html, "dialog");
  if (!slide) return null;
  const text = stripHtml(slide.inner);
  if (text.length < 40) return null;
  if (!tagIsHidden(slide.openTag)) return { text, opened: false };
  if (!control) return null;
  return { text, opened: true };
}

function findViewJobControlHtml(html: string): { controlsId: string } | null {
  const indexes = openIndexes(html, /<(?:button|a)\b/gi);
  for (const marker of html.matchAll(/\brole\s*=\s*["']button["']/gi)) {
    if (marker.index == null) continue;
    const open = html.lastIndexOf("<", marker.index);
    if (open >= 0) indexes.push(open);
  }
  for (const open of indexes) {
    const region = extractRegion(html, open);
    if (!region) continue;
    if (elementLabel(region.openTag, region.inner) !== VIEW_JOB_LABEL) continue;
    return { controlsId: controlsId(region.openTag) };
  }
  return null;
}

function elementLabel(openTag: string, inner: string): string {
  const aria = /aria-label\s*=\s*["']([^"']*)["']/i.exec(openTag)?.[1] ?? "";
  const text = stripHtml(inner);
  return (aria || text).replace(/\s+/g, " ").trim().toLowerCase();
}

function controlsId(openTag: string): string {
  const aria = /aria-controls\s*=\s*["']([^"']+)["']/i.exec(openTag)?.[1] ?? "";
  if (aria.trim()) return aria.trim().split(/\s+/)[0] ?? "";
  const href = /href\s*=\s*["']#([^"']+)["']/i.exec(openTag)?.[1] ?? "";
  return href;
}

function regionById(html: string, id: string): { openTag: string; inner: string } | null {
  if (!id) return null;
  const needle = new RegExp(`\\bid\\s*=\\s*["']${escapeRegExp(id)}["']`, "i");
  const match = needle.exec(html);
  if (!match || match.index == null) return null;
  const open = html.lastIndexOf("<", match.index);
  if (open < 0) return null;
  const openEnd = html.indexOf(">", open);
  if (openEnd < match.index) return null;
  return extractRegion(html, open);
}

function regionByRole(html: string, role: string): { openTag: string; inner: string } | null {
  const needle = new RegExp(`\\brole\\s*=\\s*["']${escapeRegExp(role)}["']`, "i");
  const match = needle.exec(html);
  if (!match || match.index == null) return null;
  const open = html.lastIndexOf("<", match.index);
  if (open < 0) return null;
  const openEnd = html.indexOf(">", open);
  if (openEnd < match.index) return null;
  return extractRegion(html, open);
}

function openIndexes(html: string, pattern: RegExp): number[] {
  const indexes: number[] = [];
  for (const match of html.matchAll(pattern)) {
    if (match.index != null) indexes.push(match.index);
  }
  return indexes;
}

function extractRegion(html: string, open: number): { openTag: string; inner: string } | null {
  if (html[open] !== "<") return null;
  const tag = html.slice(open + 1).match(/^[A-Za-z0-9]+/)?.[0]?.toLowerCase();
  if (!tag) return null;
  const openEnd = html.indexOf(">", open);
  if (openEnd < 0) return null;
  const openTag = html.slice(open, openEnd + 1);
  if (openTag.endsWith("/>")) return { openTag, inner: "" };
  const start = openEnd + 1;
  const pattern = new RegExp(`<(/?)${tag}(?=[\\s>/])`, "gi");
  pattern.lastIndex = start;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html))) {
    const end = html.indexOf(">", match.index);
    if (end < 0) return null;
    if (!html.slice(match.index, end + 1).endsWith("/>")) {
      depth += match[1] === "/" ? -1 : 1;
    }
    if (depth === 0) return { openTag, inner: html.slice(start, match.index) };
    pattern.lastIndex = end + 1;
  }
  return null;
}

function tagIsHidden(openTag: string): boolean {
  if (/(?:^|\s)hidden(?:\s|=|>|$)/i.test(openTag)) return true;
  if (/aria-hidden\s*=\s*["']true["']/i.test(openTag)) return true;
  if (/display\s*:\s*none/i.test(openTag)) return true;
  if (/visibility\s*:\s*hidden/i.test(openTag)) return true;
  return false;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
