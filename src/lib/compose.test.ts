import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { composeStructured } from "./compose";
import { parseDraftInput, type DraftInput } from "./draft";
import { SAMPLE_JOB, SAMPLE_RESUME } from "./sample";

function input(overrides: Partial<DraftInput> = {}): DraftInput {
  return {
    resume: SAMPLE_RESUME,
    jobDescription: SAMPLE_JOB,
    company: "Lumen Ledger",
    role: "Operations Manager",
    hiringManager: "",
    tone: "professional",
    length: "letter",
    language: "en",
    format: "both",
    provider: "grok",
    ...overrides,
  };
}

describe("composeStructured", () => {
  it("uses a résumé fact and leaves unsupported requirements out of the letter", () => {
    const draft = composeStructured(input());
    assert.match(draft.letter, /1,200 teams/);
    assert.match(draft.letter, /Chloe Chan/);
    assert.match(draft.letter, /chloe\.chan@example\.com/);
    assert.doesNotMatch(draft.letter, /kubernetes/i);
    assert.doesNotMatch(draft.email, /kubernetes/i);
    assert.ok(draft.omissions.some((line) => /kubernetes/i.test(line)));
    assert.equal(draft.mode, "structured");
  });

  it("does not name a company that was only implied", () => {
    const draft = composeStructured(input({ company: "", role: "", hiringManager: "" }));
    assert.doesNotMatch(draft.letter, /Lumen Ledger/);
    assert.match(draft.letter, /Dear Hiring Manager/);
    assert.match(draft.letter, /I ran the quarterly launch calendar/);
  });

  it("writes Traditional Chinese framing around an English résumé", () => {
    const draft = composeStructured(
      input({ language: "zh-Hant", hiringManager: "林先生", format: "letter" }),
    );
    assert.match(draft.letter, /林先生您好/);
    assert.match(draft.notice, /沒有翻譯/);
    assert.equal(draft.email, "");
    assert.match(draft.subject, /Operations Manager/);
  });

  it("uses 敬啟者 when no recipient is named", () => {
    const draft = composeStructured(input({ language: "zh-Hant", format: "email" }));
    assert.match(draft.email, /敬啟者/);
    assert.equal(draft.letter, "");
  });

  it("matches Traditional Chinese résumé facts and detects unsupported Chinese requirements", () => {
    const draft = composeStructured(
      input({
        language: "zh-Hant",
        format: "letter",
        resume: "陳小美\n香港\nchloe@example.com\n\n工作經歷\n- 負責每季產品發布日曆與跨部門專案管理，協調客服與工程團隊交接\n- 建立新進同事培訓清單，縮短上手時間至十一天",
        jobDescription: "營運經理\n- 熟悉跨部門專案管理與產品發布排程\n- 具備三年以上雲端容器叢集維運經驗",
      }),
    );
    assert.match(draft.letter, /產品發布日曆/);
    assert.match(draft.letter, /陳小美/);
    assert.doesNotMatch(draft.letter, /容器叢集/);
    assert.ok(draft.omissions.some((line) => /容器叢集/.test(line)));
  });

  it("parses Hong Kong comma/pipe names without mistaking locations or titles for names", () => {
    const commaName = composeStructured(
      input({
        resume: "Chan Siu Mei, Chloe | Hong Kong\nOperations Manager\n- Ran the quarterly launch calendar for 1,200 teams.",
      }),
    );
    assert.match(commaName.letter, /Chan Siu Mei, Chloe/);
    assert.doesNotMatch(commaName.letter, /Sincerely,\nHong Kong/);

    const unnamed = composeStructured(
      input({
        resume: "Hong Kong\nOperations Manager\n- Ran the quarterly launch calendar for 1,200 teams.",
      }),
    );
    assert.doesNotMatch(unnamed.letter, /Sincerely,\nHong Kong/);
    assert.doesNotMatch(unnamed.letter, /Sincerely,\nOperations Manager/);
  });
});

describe("parseDraftInput", () => {
  it("rejects a résumé that is too short", () => {
    const parsed = parseDraftInput({
      ...input(),
      resume: "Too short",
    });
    assert.equal(parsed.ok, false);
  });

  it("keeps a valid request and clips a long company name", () => {
    const parsed = parseDraftInput({
      ...input(),
      company: "Lumen ".repeat(40),
    });
    assert.equal(parsed.ok, true);
    if (parsed.ok) assert.ok(parsed.value.company.length <= 120);
  });

  it("rejects an unknown model", () => {
    const parsed = parseDraftInput({ ...input(), provider: "openai" });
    assert.equal(parsed.ok, false);
  });
});
