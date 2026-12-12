import { fitSources } from "@/lib/condense";
import { composeStructured } from "@/lib/compose";
import { EMPTY_KEYS, normalizeGeminiRetries, resolveModelKey, type ModelKeys } from "@/lib/credentials";
import { draftIsGrounded, type DraftInput, type DraftOutput, type Length, type Provider } from "@/lib/draft";
import { authenticateCaller } from "@/lib/session";
import { groundJobFields, type StructuredJobFields } from "@/lib/structure-job";

const GROK_MODEL = "grok-4.7";
const GEMINI_MODEL = "gemini-3.5-flash-lite";
const GROK_ENDPOINT = "https://api.x.ai/v1/chat/completions";
const GEMINI_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

const LETTER_SCHEMA = {
  type: "OBJECT",
  properties: {
    subject: { type: "STRING" },
    letter: { type: "STRING" },
    email: { type: "STRING" },
    usedFacts: { type: "ARRAY", items: { type: "STRING" } },
    omissions: { type: "ARRAY", items: { type: "STRING" } },
  },
  required: ["subject", "letter", "email", "usedFacts", "omissions"],
  propertyOrdering: ["subject", "letter", "email", "usedFacts", "omissions"],
};

const STRUCTURE_SCHEMA = {
  type: "OBJECT",
  properties: {
    company: { type: "STRING" },
    role: { type: "STRING" },
    description: { type: "STRING" },
  },
  required: ["company", "role", "description"],
  propertyOrdering: ["company", "role", "description"],
};

const LENGTH_GUIDE: Record<Length, string> = {
  email: "about 120 words, or about 220 Chinese characters",
  letter: "about 280 words, or about 500 Chinese characters",
  detailed: "about 430 words, or about 750 Chinese characters",
};

export type ProviderStatus = {
  grok: boolean;
  gemini: boolean;
};

export function providerStatus(keys: ModelKeys = EMPTY_KEYS): ProviderStatus {
  return {
    grok: Boolean(resolveModelKey("grok", keys).value),
    gemini: Boolean(resolveModelKey("gemini", keys).value),
  };
}

export function providerReady(provider: Provider, keys: ModelKeys = EMPTY_KEYS): boolean {
  return Boolean(resolveModelKey(provider, keys).value);
}

export class ModelError extends Error {
  readonly code: "unauthorized" | "unavailable" | "rate_limited" | "bad_response" | "ungrounded";

  constructor(code: "unauthorized" | "unavailable" | "rate_limited" | "bad_response" | "ungrounded") {
    super(code);
    this.name = "ModelError";
    this.code = code;
  }
}

export type ModelRevision = {
  instruction: string;
  subject: string;
  letter: string;
  email: string;
};

const RETRY_HINT =
  "The previous reply was unusable. Return one JSON object. subject, and the prose required by Format, must be non-empty.";

const GROUND_HINT =
  "The previous reply used a name or number that is not in the résumé, and is not a multi-word name in the job description. Remove it. Return one JSON object. subject, and the prose required by Format, must be non-empty.";

export async function writeWithModel(
  input: DraftInput,
  keys: ModelKeys = EMPTY_KEYS,
  revision?: ModelRevision,
): Promise<DraftOutput> {
  await authenticateCaller();
  const resolved = resolveModelKey(input.provider, keys);
  const key = resolved.value;
  if (!key) throw new ModelError("unauthorized");
  const retries = retryLimit(input.provider, keys);
  const system = revision ? REVISE_SYSTEM : SYSTEM;
  const fitted = await fitSources(input.resume, input.jobDescription, (prompt, user, maxTokens) =>
    runWithRetry(input.provider, retries, () => completeText(input.provider, key, prompt, user, maxTokens)),
  );
  const userText = userPrompt(
    { ...input, resume: fitted.resume, jobDescription: fitted.jobDescription },
    revision,
  );
  return runWithRetry(
    input.provider,
    retries,
    (hint) => completeOnce(input, key, system, hint ? `${userText}\n\n${hint}` : userText),
    { bad_response: RETRY_HINT, ungrounded: GROUND_HINT },
  );
}

const STRUCTURE_SYSTEM = `You extract three fields from a job posting.
Use only words that appear in the source text. Do not infer, translate, or add requirements, employers, titles, or skills.
company is the hiring company's name copied from the text, or an empty string if the text does not name one.
role is the job title copied from the text, or an empty string if the text does not name one.
description is the job description copied from the text, not a summary and not a new list of requirements. If the text has no job description, use an empty string.
Return one JSON object with keys company, role, and description. No markdown.`;

const STRUCTURE_RETRY =
  "The previous reply was unusable. Return one JSON object with keys company, role, and description.";

export async function structureJobWithModel(
  text: string,
  provider: Provider,
  keys: ModelKeys = EMPTY_KEYS,
): Promise<StructuredJobFields> {
  await authenticateCaller();
  const key = resolveModelKey(provider, keys).value;
  if (!key) throw new ModelError("unauthorized");
  const userText = ["Source text:", '"""', text.slice(0, 20_000), '"""'].join("\n");
  return runWithRetry(
    provider,
    retryLimit(provider, keys),
    (hint) => structureOnce(text, provider, key, hint ? `${userText}\n\n${hint}` : userText),
    { bad_response: STRUCTURE_RETRY },
  );
}

function retryLimit(provider: Provider, keys: ModelKeys): number {
  return provider === "gemini" ? normalizeGeminiRetries(keys.geminiRetries) : 1;
}

async function runWithRetry<T>(
  provider: Provider,
  retries: number,
  step: (hint: string) => Promise<T>,
  hints: Partial<Record<ModelError["code"], string>> = {},
): Promise<T> {
  let hint = "";
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await step(hint);
    } catch (error) {
      if (
        !(error instanceof ModelError) ||
        attempt >= retries ||
        error.code === "unauthorized" ||
        (provider !== "gemini" && !(error.code in hints))
      ) {
        throw error;
      }
      hint = hints[error.code] ?? hint;
    }
  }
}

async function structureOnce(
  source: string,
  provider: Provider,
  key: string,
  userText: string,
): Promise<StructuredJobFields> {
  const payload =
    provider === "grok"
      ? await postJson(
          GROK_ENDPOINT,
          {
            authorization: `Bearer ${key}`,
            "content-type": "application/json",
          },
          {
            model: GROK_MODEL,
            temperature: 0,
            max_tokens: 4000,
            messages: [
              { role: "system", content: STRUCTURE_SYSTEM },
              { role: "user", content: userText },
            ],
          },
        )
      : await postJson(
          GEMINI_ENDPOINT,
          {
            "content-type": "application/json",
            "x-goog-api-key": key,
          },
          geminiRequest(STRUCTURE_SYSTEM, userText, 4000, STRUCTURE_SCHEMA),
        );
  const reply = provider === "grok" ? readChatContent(payload) : readGeminiContent(payload);
  const parsed = parseModelJson(reply);
  if (!parsed) throw new ModelError("bad_response");
  return groundJobFields(source, parsed);
}

export function fallbackNotice(
  provider: Provider,
  code: ModelError["code"] | "missing",
): string {
  if (code === "missing") {
    const name = provider === "grok" ? "Grok" : "Gemini";
    return `尚未連接 ${name}，所以這是結構草稿。句子來自履歷原文，不會補上沒有的成就。`;
  }
  const name = provider === "grok" ? "Grok" : "Gemini";
  if (code === "unauthorized") {
    return `${name} 沒有接受你在設定頁儲存的金鑰，所以改用結構草稿。`;
  }
  if (code === "rate_limited") {
    return `${name} 這次收到太多請求，所以改用結構草稿。請稍後再寫。`;
  }
  if (code === "ungrounded") {
    return `${name} 寫了履歷和職缺裡沒有的內容，所以改用結構草稿。`;
  }
  if (code === "bad_response") {
    return `${name} 回傳的內容無法使用，所以改用結構草稿。`;
  }
  return `${name} 這次沒有完成，所以改用結構草稿。句子仍來自履歷原文。`;
}

async function completeOnce(
  input: DraftInput,
  key: string,
  system: string,
  userText: string,
): Promise<DraftOutput> {
  const payload =
    input.provider === "grok"
      ? await postJson(
          GROK_ENDPOINT,
          {
            authorization: `Bearer ${key}`,
            "content-type": "application/json",
          },
          {
            model: GROK_MODEL,
            temperature: 0.4,
            max_tokens: 4000,
            messages: [
              { role: "system", content: system },
              { role: "user", content: userText },
            ],
          },
        )
      : await postJson(
          GEMINI_ENDPOINT,
          {
            "content-type": "application/json",
            "x-goog-api-key": key,
          },
          geminiRequest(system, userText, 4000, LETTER_SCHEMA),
        );
  const text = input.provider === "grok" ? readChatContent(payload) : readGeminiContent(payload);
  const parsed = parseModelJson(text);
  if (!parsed) throw new ModelError("bad_response");
  return normalizeModel(input, parsed);
}

async function completeText(
  provider: Provider,
  key: string,
  system: string,
  userText: string,
  maxTokens: number,
): Promise<string> {
  const payload =
    provider === "grok"
      ? await postJson(
          GROK_ENDPOINT,
          {
            authorization: `Bearer ${key}`,
            "content-type": "application/json",
          },
          {
            model: GROK_MODEL,
            temperature: 0.2,
            max_tokens: maxTokens,
            messages: [
              { role: "system", content: system },
              { role: "user", content: userText },
            ],
          },
        )
      : await postJson(
          GEMINI_ENDPOINT,
          {
            "content-type": "application/json",
            "x-goog-api-key": key,
          },
          geminiRequest(system, userText, maxTokens),
        );
  return provider === "grok" ? readChatContent(payload) : readGeminiContent(payload);
}

function geminiRequest(
  system: string,
  userText: string,
  maxTokens: number,
  schema?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: userText }] }],
    generationConfig: {
      maxOutputTokens: maxTokens,
      ...(schema ? { responseMimeType: "application/json", responseSchema: schema } : {}),
    },
  };
}

async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      signal: AbortSignal.timeout(45_000),
      headers,
      body: JSON.stringify(body),
    });
  } catch {
    throw new ModelError("unavailable");
  }
  if (response.status === 401 || response.status === 403) throw new ModelError("unauthorized");
  if (response.status === 429) throw new ModelError("rate_limited");
  if (response.status === 400) {
    const detail = await response.text().catch(() => "");
    if (/API_KEY_INVALID|API key not valid|API key expired/i.test(detail)) {
      throw new ModelError("unauthorized");
    }
    throw new ModelError("unavailable");
  }
  if (!response.ok) throw new ModelError("unavailable");
  try {
    return await response.json();
  } catch {
    throw new ModelError("bad_response");
  }
}

const SYSTEM = `You write job application letters and emails for the person whose résumé is in the user message.
Use only facts that appear in the résumé. Never invent employers, titles, dates, metrics, tools, degrees, languages, or outcomes.
If a job requirement is not supported by the résumé, put a short phrase for it in omissions and do not claim it in the prose.
Do not flatter. Do not use the words passionate, dynamic, synergy, leverage, or "I am writing to express".
Write in the requested language. Plain text only, no markdown.
In letter and email, put each sentence on its own line. Separate the salutation, the body, and the sign-off with a blank line.
Return a JSON object with keys subject, letter, email, usedFacts, omissions.
usedFacts is an array of short phrases copied from the résumé.
omissions is an array of requirements you could not support.
When format is letter, email is an empty string. When format is email, letter is an empty string.
When format is both, the email is shorter than the letter.
Sign with the name on the résumé when one is present.
If company, role, or hiring manager is blank, use those words only when the job description states them. Otherwise stay generic ("the role", "貴公司這個職位").`;

const REVISE_SYSTEM = `You revise a job application letter or email for the person whose résumé is in the user message.
Apply the writer's instruction. Keep every other sentence as close to the current draft as you can.
Use only facts that appear in the résumé. Never invent employers, titles, dates, metrics, tools, degrees, languages, or outcomes.
If a job requirement is not supported by the résumé, put a short phrase for it in omissions and do not claim it in the prose.
Do not flatter. Do not use the words passionate, dynamic, synergy, leverage, or "I am writing to express".
Write in the requested language. Plain text only, no markdown.
In letter and email, put each sentence on its own line. Separate the salutation, the body, and the sign-off with a blank line.
Return a JSON object with keys subject, letter, email, usedFacts, omissions.
usedFacts is an array of short phrases copied from the résumé.
omissions is an array of requirements you could not support.
When format is letter, email is an empty string. When format is email, letter is an empty string.
When format is both, the email is shorter than the letter.
Sign with the name on the résumé when one is present.`;

function userPrompt(input: DraftInput, revision?: ModelRevision): string {
  const language = input.language === "zh-Hant" ? "Traditional Chinese (zh-Hant)" : "English";
  const lines = [
    `Language: ${language}`,
    `Tone: ${input.tone}`,
    `Length: ${LENGTH_GUIDE[input.length]}`,
    `Format: ${input.format}`,
    `Company (blank if unknown): ${input.company}`,
    `Role (blank if unknown): ${input.role}`,
    `Hiring manager (blank if unknown): ${input.hiringManager}`,
    "",
    "Résumé:",
    '"""',
    input.resume,
    '"""',
    "",
    "Job description:",
    '"""',
    input.jobDescription,
    '"""',
  ];
  if (revision) {
    lines.push(
      "",
      "Current subject:",
      '"""',
      revision.subject.slice(0, 180),
      '"""',
      "",
      "Current letter:",
      '"""',
      revision.letter.slice(0, 8_000),
      '"""',
      "",
      "Current email:",
      '"""',
      revision.email.slice(0, 8_000),
      '"""',
      "",
      "Writer instruction (apply this, keep the rest):",
      '"""',
      revision.instruction.trim().slice(0, 300),
      '"""',
    );
  }
  return lines.join("\n");
}

function readChatContent(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || !choices[0] || typeof choices[0] !== "object") return "";
  const message = (choices[0] as { message?: unknown }).message;
  if (!message || typeof message !== "object") return "";
  const content = (message as { content?: unknown }).content;
  return typeof content === "string" ? content : "";
}

function readGeminiContent(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const candidates = (payload as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates) || !candidates[0] || typeof candidates[0] !== "object") return "";
  const content = (candidates[0] as { content?: unknown }).content;
  if (!content || typeof content !== "object") return "";
  const parts = (content as { parts?: unknown }).parts;
  if (!Array.isArray(parts)) return "";
  return parts
    .map((part) => {
      if (!part || typeof part !== "object") return "";
      if ((part as { thought?: unknown }).thought === true) return "";
      const text = (part as { text?: unknown }).text;
      return typeof text === "string" ? text : "";
    })
    .join("");
}

function parseModelJson(content: string): Record<string, unknown> | null {
  const stripped = content.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  if (!stripped) return null;
  try {
    const value = JSON.parse(stripped) as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    const start = stripped.indexOf("{");
    const end = stripped.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        const value = JSON.parse(stripped.slice(start, end + 1)) as unknown;
        if (value && typeof value === "object" && !Array.isArray(value)) {
          return value as Record<string, unknown>;
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

function normalizeModel(input: DraftInput, raw: Record<string, unknown>): DraftOutput {
  const letter = shapeProse(clipProse(raw.letter));
  const email = shapeProse(clipProse(raw.email));
  const needsLetter = input.format !== "email";
  const needsEmail = input.format !== "letter";
  if ((needsLetter && !letter) || (needsEmail && !email)) {
    throw new ModelError("bad_response");
  }
  const usedFacts = clipList(raw.usedFacts);
  const stored = {
    usedFacts,
    letter: needsLetter ? letter : "",
    email: needsEmail ? email : "",
  };
  const context = `${input.company}\n${input.role}\n${input.hiringManager}`;
  if (!draftIsGrounded(input.resume, stored, context, input.jobDescription)) {
    throw new ModelError("ungrounded");
  }
  return {
    mode: "model",
    subject: clipProse(raw.subject).slice(0, 180) || composeStructured(input).subject,
    letter: stored.letter,
    email: stored.email,
    usedFacts,
    omissions: clipList(raw.omissions),
    notice: "",
  };
}

function clipProse(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/\u0000/g, "").trim().slice(0, 8_000);
}

const SIGN_OFF = "(?:Sincerely|Best regards|Kind regards|Yours sincerely|Warmly|Respectfully|Cordially),";

export function shapeProse(value: string): string {
  const text = value
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\\n/g, "\n")
    .trim();
  if (!text || text.includes("\n")) return text;
  let next = text;
  next = next.replace(/(Dear [^,]{1,80},)\s*/, "$1\n\n");
  next = next.replace(new RegExp(`\\s*(${SIGN_OFF})`), "\n\n$1");
  next = next.replace(new RegExp(`(${SIGN_OFF})\\s+`), "$1\n");
  next = next.replace(/((?:[^\s：]{1,12}您好|敬啟者)：)\s*/, "$1\n\n");
  next = next.replace(/(?<=[。！？.!?])\s*(此致)/, "\n\n$1");
  next = next.replace(/此致\s*敬禮/, "此致\n敬禮");
  next = next.replace(/(敬禮)\s+/, "$1\n");
  return next
    .split("\n")
    .map((line) => {
      const sentences = line
        .split(/(?<=[。！？])\s*|(?<=[a-z0-9][.!?])\s+(?=[A-Z\u4e00-\u9fff])/)
        .map((sentence) => sentence.trim())
        .filter(Boolean);
      return sentences.length > 1 ? sentences.join("\n") : line;
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function clipList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.replace(/\s+/g, " ").trim().slice(0, 240))
    .filter(Boolean)
    .slice(0, 8);
}
