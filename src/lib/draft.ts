export const TONES = ["professional", "warm", "confident", "direct"] as const;
export const LENGTHS = ["email", "letter", "detailed"] as const;
export const LANGUAGES = ["en", "zh-Hant"] as const;
export const FORMATS = ["letter", "email", "both"] as const;
export const PROVIDERS = ["grok", "gemini"] as const;

export type Tone = (typeof TONES)[number];
export type Length = (typeof LENGTHS)[number];
export type Language = (typeof LANGUAGES)[number];
export type Format = (typeof FORMATS)[number];
export type Provider = (typeof PROVIDERS)[number];

export const LIMITS = {
  resume: 20_000,
  job: 20_000,
  field: 120,
  minText: 40,
  instruction: 300,
} as const;

export type DraftInput = {
  resume: string;
  jobDescription: string;
  company: string;
  role: string;
  hiringManager: string;
  tone: Tone;
  length: Length;
  language: Language;
  format: Format;
  provider: Provider;
};

export type DraftMode = "model" | "structured";

/** A revise pass. Absent when the request is a first write. */
export type DraftRevision = {
  instruction: string;
  subject: string;
  letter: string;
  email: string;
  mode: DraftMode;
  usedFacts: string[];
  omissions: string[];
};

export type DraftOutput = {
  mode: DraftMode;
  subject: string;
  letter: string;
  email: string;
  usedFacts: string[];
  omissions: string[];
  notice: string;
};

const TONE_SET = new Set<string>(TONES);
const LENGTH_SET = new Set<string>(LENGTHS);
const LANGUAGE_SET = new Set<string>(LANGUAGES);
const FORMAT_SET = new Set<string>(FORMATS);
const PROVIDER_SET = new Set<string>(PROVIDERS);

export function parseDraftInput(
  body: unknown,
): { ok: true; value: DraftInput } | { ok: false; error: string } {
  if (!body || typeof body !== "object") {
    return { ok: false, error: "請送出履歷和職缺說明。" };
  }
  const record = body as Record<string, unknown>;
  const resume = asText(record.resume);
  const jobDescription = asText(record.jobDescription);
  if (resume.length < LIMITS.minText || jobDescription.length < LIMITS.minText) {
    return {
      ok: false,
      error: "履歷和職缺說明都再多寫一點，才有辦法對上經歷和職位要求。",
    };
  }
  if (resume.length > LIMITS.resume || jobDescription.length > LIMITS.job) {
    return { ok: false, error: "履歷或職缺說明超過 20,000 字，請先剪短再撰寫。" };
  }
  const tone = record.tone;
  const length = record.length;
  const language = record.language;
  const format = record.format;
  const provider = record.provider;
  if (typeof tone !== "string" || !TONE_SET.has(tone)) {
    return { ok: false, error: "請選擇語氣。" };
  }
  if (typeof length !== "string" || !LENGTH_SET.has(length)) {
    return { ok: false, error: "請選擇篇幅。" };
  }
  if (typeof language !== "string" || !LANGUAGE_SET.has(language)) {
    return { ok: false, error: "請選擇語言。" };
  }
  if (typeof format !== "string" || !FORMAT_SET.has(format)) {
    return { ok: false, error: "請選擇要產出求職信、電郵，或兩者。" };
  }
  if (typeof provider !== "string" || !PROVIDER_SET.has(provider)) {
    return { ok: false, error: "請選擇 Grok 或 Gemini。" };
  }
  return {
    ok: true,
    value: {
      resume,
      jobDescription,
      company: clipField(record.company),
      role: clipField(record.role),
      hiringManager: clipField(record.hiringManager),
      tone: tone as Tone,
      length: length as Length,
      language: language as Language,
      format: format as Format,
      provider: provider as Provider,
    },
  };
}

/**
 * Optional revise instruction on POST /api/draft.
 * A missing or blank instruction means a first write, and the prose fields are ignored.
 */
export function parseRevision(
  body: unknown,
): { ok: true; revision: DraftRevision | null } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: true, revision: null };
  const record = body as Record<string, unknown>;
  if (!("instruction" in record) || record.instruction == null) return { ok: true, revision: null };
  if (typeof record.instruction !== "string") {
    return { ok: false, error: "修改指示請用文字。" };
  }
  const instruction = record.instruction.replace(/\u0000/g, "").trim();
  if (!instruction) return { ok: true, revision: null };
  if (instruction.length > LIMITS.instruction) {
    return { ok: false, error: "修改指示請保持在 300 字以內。" };
  }
  return {
    ok: true,
    revision: {
      instruction,
      subject: asText(record.subject).slice(0, 180),
      letter: asText(record.letter).slice(0, 8_000),
      email: asText(record.email).slice(0, 8_000),
      mode: record.mode === "model" ? "model" : "structured",
      usedFacts: clipList(record.usedFacts),
      omissions: clipList(record.omissions),
    },
  };
}

function asText(value: unknown): string {
  return typeof value === "string" ? value.replace(/\u0000/g, "").trim() : "";
}

function clipField(value: unknown): string {
  return asText(value).replace(/\s+/g, " ").slice(0, LIMITS.field);
}

const LETTER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseLetterId(
  value: unknown,
): { ok: true; id: string | null } | { ok: false; error: string } {
  if (value == null || value === "") return { ok: true, id: null };
  if (typeof value === "string" && LETTER_ID.test(value)) return { ok: true, id: value };
  return { ok: false, error: "這封信的編號不正確。" };
}

export function parseSavedLetter(
  body: unknown,
): { ok: true; value: DraftInput & DraftOutput & { letterId: string | null } } | { ok: false; error: string } {
  const parsed = parseDraftInput(body);
  if (!parsed.ok) return parsed;
  const id = parseLetterId(body && typeof body === "object" ? (body as { letterId?: unknown }).letterId : null);
  if (!id.ok) return id;
  const record = body as Record<string, unknown>;
  const mode = record.mode === "model" ? "model" : "structured";
  return {
    ok: true,
    value: {
      ...parsed.value,
      letterId: id.id,
      mode,
      subject: asText(record.subject).slice(0, 180),
      letter: asText(record.letter).slice(0, 8_000),
      email: asText(record.email).slice(0, 8_000),
      usedFacts: clipList(record.usedFacts),
      omissions: clipList(record.omissions),
      notice: asText(record.notice).slice(0, 500),
    },
  };
}

function clipList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.replace(/\s+/g, " ").trim().slice(0, 240))
    .filter(Boolean)
    .slice(0, 8);
}

const SALUTATION = new Set([
  "dear",
  "hiring",
  "manager",
  "sincerely",
  "regards",
  "hello",
  "please",
  "from",
  "thank",
  "thanks",
]);

/**
 * Ordinary words a letter may capitalize only because they open a sentence.
 * Names, tools, and employers stay out of this set so a sentence that starts
 * with one of them is still checked against the résumé.
 */
const ORDINARY_OPENER = new Set(
  `the and for with from this that these those there here they their them then than also but not yet nor you your our his her she him its was were are been being have has had can may must will shall should would could might did does done into onto upon over under about after before during while since until because although though however therefore thus hence meanwhile instead rather still already often usually typically generally specifically notably recently earlier later finally first second third next last now today together another further furthermore moreover besides additionally previously currently overall regarding throughout within across beyond between among around through without against toward towards inside outside above below alongside using having given based following working looking hoping happy glad pleased welcome ready open able available interested confident best kind yours warmly cheers respectfully cordially hope feel free let wish want wanted like just even only such some any all each both one two three many most more several other others same very much well back out off new old own per via plus including include experience background relevant related prior previous current recent contact led managed ran built cut kept coordinated designed shipped owned reduced launched wrote created supported partnered introduced improved delivered established trained hired analyzed analysed drove grew defined scoped planned hosted edited reviewed negotiated migrated automated documented measured tracked reported presented mentored onboarded implemented deployed maintained researched conducted facilitated organized organised prepared produced published handled resolved investigated`.split(
    /\s+/,
  ),
);

const NAME_PHRASE =
  /\b[A-Z][A-Za-z0-9+.#-]{2,}(?:(?:\s+(?:of|and|the|&)\s+|\s+)[A-Z][A-Za-z0-9+.#-]{2,})+\b/g;
const NUMBER_TOKEN = /(?<![A-Za-z0-9])(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?(?![A-Za-z0-9])/g;
const NAME_JOINER = new Set(["of", "and", "the", "&"]);

/**
 * A draft is grounded when every cited fact is copied from the résumé,
 * every proper noun already appears in the résumé, the company, the role,
 * the hiring manager, or a multi-word name in the job description,
 * and every number already appears in one of those sources.
 * A single capitalized word in the job description, such as a required tool,
 * does not become an allowed claim.
 * A capitalized ordinary word at the start of a sentence is not a proper noun.
 */
export function draftIsGrounded(
  resume: string,
  draft: { usedFacts: string[]; letter: string; email: string },
  context = "",
  jobDescription = "",
): boolean {
  if (!factsAppearInResume(resume, draft.usedFacts)) return false;
  const prose = `${draft.letter}\n${draft.email}`;
  const haystack = `${resume}\n${context}`;
  const jobNames = namesInJob(jobDescription);
  const nounsSupported = properNouns(prose).every(
    (token) =>
      SALUTATION.has(token.toLowerCase()) ||
      textHasToken(haystack, token) ||
      jobNames.has(token.toLowerCase()),
  );
  if (!nounsSupported) return false;
  const allowedNumbers = new Set(numberTokens(`${haystack}\n${jobDescription}`));
  return numberTokens(prose).every((token) => allowedNumbers.has(token));
}

function namesInJob(job: string): Set<string> {
  const names = new Set<string>();
  for (const match of job.matchAll(NAME_PHRASE)) {
    for (const token of match[0].split(/\s+/)) {
      const lower = token.toLowerCase();
      if (!NAME_JOINER.has(lower)) names.add(lower);
    }
  }
  return names;
}

function numberTokens(text: string): string[] {
  return [...text.matchAll(NUMBER_TOKEN)].map((match) => match[0].replace(/,/g, ""));
}

function factsAppearInResume(resume: string, facts: string[]): boolean {
  const haystack = normalizeMatch(resume);
  return facts.every((fact) => {
    const needle = normalizeMatch(fact).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    return needle.length === 0 || haystack.includes(needle);
  });
}

function normalizeMatch(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

function properNouns(prose: string): string[] {
  const tokens: string[] = [];
  for (const match of prose.matchAll(/\b[A-Z][A-Za-z0-9+.#-]{2,}\b/g)) {
    const token = match[0];
    if (!token || isOrdinaryOpener(prose, match.index ?? 0, token)) continue;
    tokens.push(token);
  }
  return tokens;
}

function isOrdinaryOpener(prose: string, index: number, token: string): boolean {
  if (!ORDINARY_OPENER.has(token.toLowerCase())) return false;
  if (/[A-Z]/.test(token.slice(1))) return false;
  return isSentenceInitial(prose, index);
}

function isSentenceInitial(prose: string, index: number): boolean {
  let cursor = index;
  while (cursor > 0 && /[ \t"'“”‘’«»]/.test(prose[cursor - 1] ?? "")) cursor -= 1;
  if (cursor === 0) return true;
  return /[.!?。！？\n:：,，;；—–]/.test(prose[cursor - 1] ?? "");
}

function textHasToken(haystack: string, token: string): boolean {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^A-Za-z0-9])${escaped}(?:[^A-Za-z0-9]|$)`, "i").test(haystack);
}
