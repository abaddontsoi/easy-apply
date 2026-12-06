import { PROVIDERS, type Provider } from "@/lib/draft";

const PROVIDER_SET = new Set<string>(PROVIDERS);

export type StructuredJobFields = {
  company: string;
  role: string;
  description: string;
};

/**
 * Keep a model field only when that exact text already appears in the source.
 * A missing or invented value becomes an empty string.
 */
export function groundJobFields(source: string, raw: Record<string, unknown>): StructuredJobFields {
  return {
    company: groundedExcerpt(source, raw.company, 120, 1),
    role: groundedExcerpt(source, raw.role, 120, 1),
    description: groundedExcerpt(source, raw.description, 20_000, 40),
  };
}

export function parseStructureInput(
  body: unknown,
): { ok: true; text: string; provider: Provider } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "請送出職缺說明。" };
  const record = body as Record<string, unknown>;
  const text = typeof record.text === "string" ? record.text.replace(/\u0000/g, "").trim() : "";
  if (text.length < 40) return { ok: false, error: "職缺說明再多一點，才拆得了公司和職位。" };
  if (text.length > 20_000) return { ok: false, error: "職缺說明超過 20,000 字，請先剪短。" };
  if (typeof record.provider !== "string" || !PROVIDER_SET.has(record.provider)) {
    return { ok: false, error: "請選擇 Grok 或 Gemini。" };
  }
  return { ok: true, text, provider: record.provider as Provider };
}

function groundedExcerpt(source: string, value: unknown, max: number, min: number): string {
  if (typeof value !== "string") return "";
  const trimmed = value.replace(/\u0000/g, "").trim().slice(0, max);
  if (trimmed.length < min) return "";
  const needle = normalize(trimmed);
  if (!needle || !normalize(source).includes(needle)) return "";
  return trimmed;
}

function normalize(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}
