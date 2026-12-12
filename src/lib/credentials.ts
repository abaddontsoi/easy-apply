export type KeySource = "user" | "system" | "none";

export type ResolvedSecret = {
  value: string;
  source: KeySource;
};

export const DEFAULT_GEMINI_RETRIES = 3;
export const MAX_GEMINI_RETRIES = 10;

export type ModelKeys = {
  grok: string;
  gemini: string;
  geminiRetries?: number;
};

export type StoredKeys = {
  grok: string;
  gemini: string;
  geminiRetries: number;
};

export type KeyFieldStatus = {
  source: KeySource;
  mask: string;
};

export type SettingsView = {
  grok: KeyFieldStatus;
  gemini: KeyFieldStatus;
  geminiRetries: number;
};

export type KeyPatch = Partial<StoredKeys>;

const SECRET_PATTERN = /^[\x21-\x7E]{8,200}$/;

export const EMPTY_KEYS: StoredKeys = {
  grok: "",
  gemini: "",
  geminiRetries: DEFAULT_GEMINI_RETRIES,
};

export function normalizeGeminiRetries(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_GEMINI_RETRIES
    ? value
    : DEFAULT_GEMINI_RETRIES;
}

export function maskSecret(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  return `••••${trimmed.slice(-4)}`;
}

export function parseKeyPatch(value: unknown): { ok: true; patch: KeyPatch } | { ok: false; error: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "請送出完整的內容。" };
  }
  const record = value as Record<string, unknown>;
  const patch: KeyPatch = {};
  for (const field of ["grok", "gemini"] as const) {
    if (!Object.prototype.hasOwnProperty.call(record, field)) continue;
    const raw = record[field];
    if (raw === null) {
      patch[field] = "";
      continue;
    }
    if (typeof raw !== "string") return { ok: false, error: "金鑰格式不對。" };
    const trimmed = raw.trim();
    if (!trimmed) {
      patch[field] = "";
      continue;
    }
    if (!SECRET_PATTERN.test(trimmed)) {
      return { ok: false, error: "金鑰只能是 8 到 200 個不含空白的字元。" };
    }
    patch[field] = trimmed;
  }
  if (Object.prototype.hasOwnProperty.call(record, "geminiRetries")) {
    const retries = record.geminiRetries;
    if (
      typeof retries !== "number" ||
      !Number.isInteger(retries) ||
      retries < 0 ||
      retries > MAX_GEMINI_RETRIES
    ) {
      return { ok: false, error: `Gemini 重試次數須為 0 到 ${MAX_GEMINI_RETRIES} 的整數。` };
    }
    patch.geminiRetries = retries;
  }
  if (Object.keys(patch).length === 0) return { ok: false, error: "沒有要儲存的設定。" };
  return { ok: true, patch };
}

export function resolveOwnedSecret(userValue: string, systemValue: string | undefined): ResolvedSecret {
  const own = userValue.trim();
  if (own) {
    const cleaned = cleanSecret(own);
    return { value: cleaned, source: "user" };
  }
  const system = cleanSecret(systemValue ?? "");
  return system ? { value: system, source: "system" } : { value: "", source: "none" };
}

export function resolveModelKey(provider: "grok" | "gemini", keys: ModelKeys = EMPTY_KEYS): ResolvedSecret {
  const userValue = provider === "grok" ? keys.grok : keys.gemini;
  return resolveOwnedSecret(userValue, undefined);
}

export function describeKeys(keys: ModelKeys): SettingsView {
  return {
    grok: describeField(keys.grok),
    gemini: describeField(keys.gemini),
    geminiRetries: normalizeGeminiRetries(keys.geminiRetries),
  };
}

function describeField(userValue: string): KeyFieldStatus {
  const resolved = resolveOwnedSecret(userValue, undefined);
  if (resolved.source === "user") return { source: "user", mask: maskSecret(userValue) };
  return { source: "none", mask: "" };
}

function cleanSecret(value: string): string {
  let token = value.trim();
  if (
    (token.startsWith("\"") && token.endsWith("\"")) ||
    (token.startsWith("'") && token.endsWith("'"))
  ) {
    token = token.slice(1, -1).trim();
  }
  if (!token || /\s/.test(token)) return "";
  return token;
}
