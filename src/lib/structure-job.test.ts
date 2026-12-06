import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { EMPTY_KEYS } from "./credentials";
import { structureJobWithModel } from "./models";
import { UnauthenticatedError } from "./session";
import { groundJobFields, parseStructureInput } from "./structure-job";
import { allowServiceUserForTests, setSupabaseTestDoubles } from "./supabase";

const SOURCE = [
  "Application Developer",
  "Harbour Cloud",
  "Own the payments ledger, mentor four engineers, and ship the due diligence research platform used by client teams.",
].join("\n");

const FAKE_KEY = "unit-test-key";
const KEYS = ["XAI_API_KEY", "GEMINI_API_KEY"] as const;
const savedKeys = new Map<string, string | undefined>();
const originalFetch = globalThis.fetch;

describe("groundJobFields", () => {
  it("keeps copied fields and clears a company or requirement that is not in the text", () => {
    const grounded = groundJobFields(SOURCE, {
      company: "Harbour Cloud",
      role: "Application Developer",
      description:
        "Own the payments ledger, mentor four engineers, and ship the due diligence research platform used by client teams.",
    });
    assert.equal(grounded.company, "Harbour Cloud");
    assert.equal(grounded.role, "Application Developer");
    assert.match(grounded.description, /due diligence research platform/);

    const invented = groundJobFields(SOURCE, {
      company: "Invented Labs",
      role: "Senior Application Developer",
      description: "Must have 10 years of Kubernetes and own the on-call rotation for the payments group.",
    });
    assert.equal(invented.company, "");
    assert.equal(invented.role, "");
    assert.equal(invented.description, "");
  });

  it("leaves a field empty when the model omits it", () => {
    const grounded = groundJobFields(SOURCE, {
      company: "Harbour Cloud",
      description:
        "Own the payments ledger, mentor four engineers, and ship the due diligence research platform used by client teams.",
    });
    assert.equal(grounded.role, "");
    assert.equal(grounded.company, "Harbour Cloud");
  });
});

describe("parseStructureInput", () => {
  it("rejects a short posting and an unknown provider", () => {
    assert.equal(parseStructureInput({ text: "too short", provider: "grok" }).ok, false);
    assert.equal(parseStructureInput({ text: SOURCE, provider: "openai" }).ok, false);
    const parsed = parseStructureInput({ text: SOURCE, provider: "gemini" });
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.provider, "gemini");
  });
});

describe("structureJobWithModel", { concurrency: 1 }, () => {
  beforeEach(() => {
    allowServiceUserForTests();
  });

  afterEach(() => {
    setSupabaseTestDoubles(null);
    for (const [key, value] of savedKeys) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    savedKeys.clear();
    globalThis.fetch = originalFetch;
  });

  it("asks Grok only to extract fields and drops text that was not in the posting", async () => {
    rememberKeys();
    process.env.XAI_API_KEY = FAKE_KEY;
    delete process.env.GEMINI_API_KEY;
    const calls = stubFetch({
      choices: [
        {
          message: {
            content: JSON.stringify({
              company: "Invented Labs",
              role: "Application Developer",
              description: `${SOURCE}\nMust have 10 years of Kubernetes.`,
            }),
          },
        },
      ],
    });
    const fields = await structureJobWithModel(SOURCE, "grok");
    assert.equal(fields.company, "");
    assert.equal(fields.role, "Application Developer");
    assert.equal(fields.description, "");
    assert.equal(calls.length, 1);
    assert.match(calls[0]?.url ?? "", /api\.x\.ai/);
    const body = JSON.parse(String(calls[0]?.init.body)) as { model?: string };
    assert.equal(body.model, "grok-4.7");
    assert.equal(new Headers(calls[0]?.init.headers).get("authorization"), `Bearer ${FAKE_KEY}`);
  });

  it("sends the posting to Gemini flash-lite and keeps a verbatim description", async () => {
    rememberKeys();
    delete process.env.XAI_API_KEY;
    process.env.GEMINI_API_KEY = FAKE_KEY;
    const description =
      "Own the payments ledger, mentor four engineers, and ship the due diligence research platform used by client teams.";
    const calls = stubFetch({
      candidates: [
        {
          content: {
            parts: [
              {
                text: JSON.stringify({
                  company: "Harbour Cloud",
                  role: "",
                  description,
                }),
              },
            ],
          },
        },
      ],
    });
    const fields = await structureJobWithModel(SOURCE, "gemini", EMPTY_KEYS);
    assert.equal(fields.company, "Harbour Cloud");
    assert.equal(fields.role, "");
    assert.equal(fields.description, description);
    assert.match(calls[0]?.url ?? "", /gemini-3\.5-flash-lite/);
    assert.equal(new Headers(calls[0]?.init.headers).get("x-goog-api-key"), FAKE_KEY);
  });

  it("rejects a caller who is not signed in", async () => {
    rememberKeys();
    process.env.XAI_API_KEY = FAKE_KEY;
    setSupabaseTestDoubles({
      createAuthClient: async () => null,
    });
    await assert.rejects(
      structureJobWithModel(SOURCE, "grok"),
      (error: unknown) => error instanceof UnauthenticatedError,
    );
  });
});

function rememberKeys(): void {
  for (const key of KEYS) {
    if (!savedKeys.has(key)) savedKeys.set(key, process.env[key]);
  }
}

function stubFetch(payload: unknown): { url: string; init: RequestInit }[] {
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return Response.json(payload);
  }) as typeof fetch;
  return calls;
}
