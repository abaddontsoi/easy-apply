import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { POST as draft } from "../../src/app/api/draft/route";
import { USER_A, installDesk, jsonRequest, letterBody, readPayload, configureTestEnv, installTestEnv, storeModelKey } from "./harness";

const FAKE_KEY = "unit-test-key";

installTestEnv();

describe("draft route", { concurrency: 1 }, () => {
  it("rejects an unconfigured project and a signed-out writer", async () => {
    const missing = await draft(jsonRequest("http://127.0.0.1/api/draft", letterBody()));
    assert.equal(missing.status, 503);

    configureTestEnv();
    const desk = installDesk([USER_A]);
    desk.signInAs(null);
    const signedOut = await draft(jsonRequest("http://127.0.0.1/api/draft", letterBody()));
    assert.equal(signedOut.status, 401);
  });

  it("stores a structured draft without calling a model when no key is set", async () => {
    configureTestEnv();
    const desk = installDesk([USER_A]);
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      throw new Error("network");
    }) as typeof fetch;

    const response = await draft(jsonRequest("http://127.0.0.1/api/draft", letterBody({ letterId: "not-a-uuid" })));
    assert.equal(response.status, 400);
    assert.equal(called, false);
    assert.equal(desk.rows.length, 0);

    const written = await draft(jsonRequest("http://127.0.0.1/api/draft", letterBody()));
    assert.equal(written.status, 200);
    const body = await readPayload(written);
    assert.equal(body.mode, "structured");
    assert.equal(body.stored, true);
    assert.match(String(body.notice), /尚未連接 Grok/);
    assert.match(String(body.letter), /1,200 teams/);
    assert.doesNotMatch(String(body.letter), /kubernetes/i);
    assert.equal(called, false);
    assert.equal(desk.rows.length, 1);
    assert.equal(desk.rows[0]?.user_id, USER_A.id);
    assert.match(String(desk.rows[0]?.letter), /1,200 teams/);
  });

  it("keeps the structured draft when the model rejects the key", async () => {
    configureTestEnv();
    const desk = installDesk([USER_A]);
    storeModelKey(desk, USER_A.id, { grok: FAKE_KEY });
    const calls: string[] = [];
    globalThis.fetch = (async (url: RequestInfo | URL) => {
      calls.push(String(url));
      return new Response("no", { status: 401 });
    }) as typeof fetch;

    const response = await draft(jsonRequest("http://127.0.0.1/api/draft", letterBody()));
    assert.equal(response.status, 200);
    const body = await readPayload(response);
    assert.equal(body.mode, "structured");
    assert.equal(body.stored, true);
    assert.match(String(body.notice), /設定頁/);
    assert.match(String(body.letter), /Chloe Chan/);
    assert.equal(calls.length, 1);
    assert.match(calls[0] ?? "", /api\.x\.ai/);
    assert.equal(desk.rows[0]?.user_id, USER_A.id);
  });

  it("stops the ninth write inside ten minutes", async () => {
    configureTestEnv();
    const desk = installDesk([USER_A]);
    for (let count = 0; count < 8; count += 1) {
      const response = await draft(jsonRequest("http://127.0.0.1/api/draft", letterBody({ role: `Role ${count}` })));
      assert.equal(response.status, 200);
    }
    const blocked = await draft(jsonRequest("http://127.0.0.1/api/draft", letterBody()));
    assert.equal(blocked.status, 429);
    assert.match(String((await readPayload(blocked)).error), /八次/);
    assert.equal(desk.rows.length, 8);
    assert.ok(desk.rows.every((row) => row.user_id === USER_A.id));
  });

  it("keeps the submitted letter when a revise call fails", async () => {
    configureTestEnv();
    const desk = installDesk([USER_A]);
    storeModelKey(desk, USER_A.id, { grok: FAKE_KEY });
    globalThis.fetch = (async () => new Response("no", { status: 503 })) as typeof fetch;
    const kept = "Please keep this exact sentence about the launch calendar.";

    const response = await draft(
      jsonRequest(
        "http://127.0.0.1/api/draft",
        letterBody({
          instruction: "把開頭寫短",
          mode: "model",
          letter: kept,
          subject: "Kept subject",
        }),
      ),
    );
    assert.equal(response.status, 200);
    const body = await readPayload(response);
    assert.equal(body.mode, "model");
    assert.equal(body.letter, kept);
    assert.equal(body.subject, "Kept subject");
    assert.equal(body.stored, true);
    assert.match(String(body.notice), /這次沒有完成/);
    assert.doesNotMatch(String(body.letter), /From the résumé/);
    assert.equal(desk.rows.length, 1);
    assert.equal(desk.rows[0]?.letter, kept);
    assert.equal(desk.rows[0]?.mode, "model");
  });

  it("does not store invented model prose or an ungrounded revision as a clean draft", async () => {
    configureTestEnv();
    const desk = installDesk([USER_A]);
    storeModelKey(desk, USER_A.id, { grok: FAKE_KEY });
    globalThis.fetch = (async () =>
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                subject: "Hello",
                letter: "I received a Nobel Prize while working at SpaceX in 2019.",
                email: "I joined SpaceX after the Nobel Prize.",
                usedFacts: ["Nobel Prize", "SpaceX"],
                omissions: [],
              }),
            },
          },
        ],
      })) as typeof fetch;

    const invented = await draft(jsonRequest("http://127.0.0.1/api/draft", letterBody()));
    assert.equal(invented.status, 200);
    const inventedBody = await readPayload(invented);
    assert.equal(inventedBody.mode, "structured");
    assert.match(String(inventedBody.notice), /沒有的內容/);
    assert.doesNotMatch(String(inventedBody.letter), /Nobel|SpaceX/);
    assert.doesNotMatch(String(inventedBody.email), /Nobel|SpaceX/);
    assert.match(String(inventedBody.letter), /1,200 teams/);
    assert.doesNotMatch(String(desk.rows[0]?.letter), /Nobel|SpaceX/);
    assert.match(String(desk.rows[0]?.letter), /1,200 teams/);

    desk.secrets.length = 0;
    const revised = await draft(
      jsonRequest(
        "http://127.0.0.1/api/draft",
        letterBody({
          instruction: "補上叢集經驗",
          mode: "structured",
          letter: "I have Kubernetes experience running production clusters.",
          email: "I have Kubernetes experience running production clusters.",
          usedFacts: ["Ran the quarterly launch calendar"],
        }),
      ),
    );
    assert.equal(revised.status, 200);
    const revisedBody = await readPayload(revised);
    assert.equal(revisedBody.mode, "structured");
    assert.doesNotMatch(String(revisedBody.letter), /Kubernetes/);
    assert.doesNotMatch(String(revisedBody.email), /Kubernetes/);
    assert.match(String(revisedBody.letter), /1,200 teams/);
    assert.equal(String(desk.rows.at(-1)?.letter).includes("Kubernetes"), false);
  });

  it("does not spend a write on a body that fails to parse", async () => {
    configureTestEnv();
    const desk = installDesk([USER_A]);
    for (let count = 0; count < 8; count += 1) {
      const rejected = await draft(jsonRequest("http://127.0.0.1/api/draft", {}));
      assert.equal(rejected.status, 400);
    }
    const written = await draft(jsonRequest("http://127.0.0.1/api/draft", letterBody()));
    assert.equal(written.status, 200);
    assert.equal(desk.rows.length, 1);

    for (let count = 1; count < 8; count += 1) {
      const again = await draft(jsonRequest("http://127.0.0.1/api/draft", letterBody({ role: `Role ${count}` })));
      assert.equal(again.status, 200);
    }
    const blocked = await draft(jsonRequest("http://127.0.0.1/api/draft", letterBody()));
    assert.equal(blocked.status, 429);
    assert.equal(desk.rows.length, 8);
  });

  it("keeps a grounded Gemini letter instead of switching to the structured draft", async () => {
    configureTestEnv();
    const desk = installDesk([USER_A]);
    storeModelKey(desk, USER_A.id, { gemini: FAKE_KEY });
    const letter = [
      "Dear Hiring Manager,",
      "",
      "I am applying for the Operations Manager role at Lumen Ledger. I ran the quarterly launch calendar for a product used by 1,200 teams.",
      "",
      "Before that, I coordinated the launch calendar.",
      "",
      "Best regards,",
      "Chloe Chan",
    ].join("\n");
    const email = [
      "I am applying for the Operations Manager role at Lumen Ledger.",
      "",
      "I ran the quarterly launch calendar for a product used by 1,200 teams.",
      "",
      "Kind regards,",
      "Chloe Chan",
    ].join("\n");
    const calls: { url: string; init: RequestInit }[] = [];
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return Response.json({
        candidates: [
          {
            content: {
              role: "model",
              parts: [
                { thought: true, text: "use only the résumé" },
                {
                  thoughtSignature: "unit-test-signature",
                  text: JSON.stringify({
                    subject: "Application for Operations Manager",
                    letter,
                    email,
                    usedFacts: ["1,200 teams", "Ran the quarterly launch calendar"],
                    omissions: ["Kubernetes"],
                  }),
                },
              ],
            },
            finishReason: "STOP",
          },
        ],
      });
    }) as typeof fetch;

    const response = await draft(
      jsonRequest(
        "http://127.0.0.1/api/draft",
        letterBody({
          provider: "gemini",
          letterId: null,
          mode: "structured",
          subject: "",
          letter: "",
          email: "",
          usedFacts: [],
          omissions: [],
          notice: "",
        }),
      ),
    );
    assert.equal(response.status, 200);
    const body = await readPayload(response);
    assert.equal(body.mode, "model");
    assert.equal(body.notice, "");
    assert.equal(body.letter, letter);
    assert.equal(body.email, email);
    assert.equal(calls.length, 1);
    assert.match(calls[0]?.url ?? "", /generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-3\.5-flash-lite:generateContent/);
    assert.equal(desk.rows[0]?.mode, "model");
    assert.equal(desk.rows[0]?.letter, letter);
    assert.equal(desk.rows[0]?.notice, "");
  });

  it("rejects an instruction longer than 300 characters before storing a letter", async () => {
    configureTestEnv();
    const desk = installDesk([USER_A]);
    const response = await draft(
      jsonRequest("http://127.0.0.1/api/draft", letterBody({ instruction: "改".repeat(301) })),
    );
    assert.equal(response.status, 400);
    assert.match(String((await readPayload(response)).error), /300/);
    assert.equal(desk.rows.length, 0);
  });

  it("retries Gemini generation up to the user's configured retry setting", async () => {
    configureTestEnv();
    const desk = installDesk([USER_A]);
    storeModelKey(desk, USER_A.id, { gemini: FAKE_KEY, geminiRetries: 2 });
    let attempts = 0;
    globalThis.fetch = (async () => {
      attempts += 1;
      if (attempts <= 2) return new Response("overloaded", { status: 503 });
      return Response.json({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    subject: "Application for Operations Manager",
                    letter: "Ran the quarterly launch calendar for a B2B workflow product used by 1,200 teams.",
                    email: "",
                    usedFacts: ["1,200 teams"],
                    omissions: [],
                  }),
                },
              ],
            },
          },
        ],
      });
    }) as typeof fetch;

    const recovered = await draft(
      jsonRequest("http://127.0.0.1/api/draft", letterBody({ provider: "gemini", format: "letter" })),
    );
    assert.equal(recovered.status, 200);
    const recoveredBody = await readPayload(recovered);
    assert.equal(recoveredBody.mode, "model");
    assert.equal(attempts, 3);

    attempts = 0;
    globalThis.fetch = (async () => {
      attempts += 1;
      return new Response("overloaded", { status: 503 });
    }) as typeof fetch;
    const exhausted = await draft(
      jsonRequest("http://127.0.0.1/api/draft", letterBody({ provider: "gemini", format: "letter" })),
    );
    assert.equal(exhausted.status, 200);
    const exhaustedBody = await readPayload(exhausted);
    assert.equal(exhaustedBody.mode, "structured");
    assert.equal(attempts, 3);
  });
});
