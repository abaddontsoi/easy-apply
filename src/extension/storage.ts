import type { ExtensionTokens } from "@/lib/http";
import type { SelectedJob } from "@/lib/selected-job";

export const DEFAULT_SERVER_ORIGIN = "http://127.0.0.1:4747";

const ORIGIN_KEY = "easy-apply.server-origin";
const SESSION_KEY = "easy-apply.auth-tokens";
const CAPTURED_JOB_KEY = "easy-apply.captured-job";
const DESK_HANDOFF_KEY = "easy-apply.desk-handoff";

const memoryLocal = new Map<string, unknown>();
const memorySession = new Map<string, unknown>();

export function normalizeServerOrigin(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.username || url.password) return null;
    const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost";
    if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export async function readServerOrigin(): Promise<string> {
  const raw = await getArea("local", ORIGIN_KEY);
  if (typeof raw === "string") {
    const valid = normalizeServerOrigin(raw);
    if (valid) return valid;
  }
  return DEFAULT_SERVER_ORIGIN;
}

export async function writeServerOrigin(origin: string): Promise<string | null> {
  const valid = normalizeServerOrigin(origin);
  if (!valid) return null;
  await setArea("local", ORIGIN_KEY, valid);
  return valid;
}

export async function readAuthTokens(): Promise<ExtensionTokens | null> {
  const raw = await getArea("session", SESSION_KEY);
  if (!raw || typeof raw !== "object") return null;
  const record = raw as { accessToken?: unknown; refreshToken?: unknown; expiresAt?: unknown };
  if (typeof record.accessToken !== "string" || !record.accessToken) return null;
  if (typeof record.refreshToken !== "string" || !record.refreshToken) return null;
  return {
    accessToken: record.accessToken,
    refreshToken: record.refreshToken,
    expiresAt: typeof record.expiresAt === "number" ? record.expiresAt : null,
  };
}

export async function writeAuthTokens(tokens: ExtensionTokens): Promise<void> {
  await setArea("session", SESSION_KEY, tokens);
}

export async function clearAuthTokens(): Promise<void> {
  await removeArea("session", SESSION_KEY);
}

export async function stashCapturedJob(job: SelectedJob): Promise<void> {
  await setArea("local", CAPTURED_JOB_KEY, clipStoredJob(job));
}

/** Writes a job for a newly opened full-desk tab. The side panel inbox does not read this key. */
export async function stageFullDeskJob(job: SelectedJob): Promise<void> {
  if (!job.text.trim()) return;
  await setArea("local", DESK_HANDOFF_KEY, clipStoredJob(job));
}

let takingJob: Promise<SelectedJob | null> | null = null;
let takingDesk: Promise<SelectedJob | null> | null = null;

export async function takeCapturedJob(): Promise<SelectedJob | null> {
  if (takingJob) {
    await takingJob;
    return null;
  }
  takingJob = readAndRemoveJob(CAPTURED_JOB_KEY);
  try {
    return await takingJob;
  } finally {
    takingJob = null;
  }
}

export async function takeDeskHandoff(): Promise<SelectedJob | null> {
  if (takingDesk) {
    await takingDesk;
    return null;
  }
  takingDesk = readAndRemoveJob(DESK_HANDOFF_KEY);
  try {
    return await takingDesk;
  } finally {
    takingDesk = null;
  }
}

function clipStoredJob(job: SelectedJob): SelectedJob {
  return {
    company: job.company.slice(0, 120),
    role: job.role.slice(0, 120),
    text: job.text.slice(0, 20_000),
  };
}

async function readAndRemoveJob(key: string): Promise<SelectedJob | null> {
  const raw = await getArea("local", key);
  await removeArea("local", key);
  if (!raw || typeof raw !== "object") return null;
  const record = raw as { company?: unknown; role?: unknown; text?: unknown };
  if (typeof record.company !== "string" || typeof record.role !== "string" || typeof record.text !== "string") {
    return null;
  }
  if (!record.text.trim()) return null;
  return clipStoredJob({ company: record.company, role: record.role, text: record.text });
}

export const CAPTURED_JOB_STORAGE_KEY = CAPTURED_JOB_KEY;

async function getArea(kind: "local" | "session", key: string): Promise<unknown> {
  const area = chromeArea(kind);
  if (area) {
    const items = await area.get(key);
    return items[key];
  }
  return (kind === "local" ? memoryLocal : memorySession).get(key);
}

async function setArea(kind: "local" | "session", key: string, value: unknown): Promise<void> {
  const area = chromeArea(kind);
  if (area) {
    await area.set({ [key]: value });
    return;
  }
  (kind === "local" ? memoryLocal : memorySession).set(key, value);
}

async function removeArea(kind: "local" | "session", key: string): Promise<void> {
  const area = chromeArea(kind);
  if (area) {
    await area.remove(key);
    return;
  }
  (kind === "local" ? memoryLocal : memorySession).delete(key);
}

function chromeArea(kind: "local" | "session"): chrome.storage.StorageArea | null {
  if (typeof chrome === "undefined" || !chrome.storage) return null;
  return kind === "local" ? chrome.storage.local : chrome.storage.session;
}
