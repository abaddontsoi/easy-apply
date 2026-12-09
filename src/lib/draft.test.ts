import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  LIMITS,
  draftIsGrounded,
  parseDraftInput,
  parseLetterId,
  parseRevision,
  parseSavedLetter,
} from "./draft";

const LETTER_ID = "123e4567-e89b-42d3-a456-426614174000";

function request(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    resume: "a".repeat(LIMITS.minText),
    jobDescription: "b".repeat(LIMITS.minText),
    company: "Lumen Ledger",
    role: "Operations Manager",
    hiringManager: "Lin",
    tone: "professional",
    length: "letter",
    language: "en",
    format: "both",
    provider: "grok",
    ...overrides,
  };
}

describe("parseDraftInput", () => {
  it("rejects a missing body and a short job description", () => {
    assert.equal(parseDraftInput(null).ok, false);
    assert.equal(parseDraftInput("resume").ok, false);
    const short = parseDraftInput(request({ jobDescription: "b".repeat(LIMITS.minText - 1) }));
    assert.equal(short.ok, false);
    if (!short.ok) assert.match(short.error, /再多寫一點/);
  });

  it("rejects text over the limit and unknown choices", () => {
    const long = parseDraftInput(request({ resume: "a".repeat(LIMITS.resume + 1) }));
    assert.equal(long.ok, false);
    if (!long.ok) assert.match(long.error, /20,000/);
    for (const field of ["tone", "length", "language", "format", "provider"] as const) {
      assert.equal(parseDraftInput(request({ [field]: "nope" })).ok, false);
    }
  });

  it("strips null bytes and collapses a field to 120 characters", () => {
    const parsed = parseDraftInput(
      request({
        resume: `${"a".repeat(LIMITS.minText)}\u0000kept`,
        company: "  North   Wind  ",
        role: ` ${"R".repeat(200)} `,
      }),
    );
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.match(parsed.value.resume, /kept/);
    assert.doesNotMatch(parsed.value.resume, /\u0000/);
    assert.equal(parsed.value.company, "North Wind");
    assert.equal(parsed.value.role.length, LIMITS.field);
  });
});

describe("parseRevision", () => {
  it("ignores a blank instruction and rejects one that is too long", () => {
    assert.deepEqual(parseRevision(request()), { ok: true, revision: null });
    assert.deepEqual(parseRevision(request({ instruction: "   " })), { ok: true, revision: null });
    const long = parseRevision(request({ instruction: "改".repeat(LIMITS.instruction + 1) }));
    assert.equal(long.ok, false);
    if (!long.ok) assert.match(long.error, /300/);
    const parsed = parseRevision(
      request({
        instruction: "  把開頭寫短  ",
        mode: "nope",
        subject: "s".repeat(200),
        letter: "現有的信",
        email: "",
      }),
    );
    assert.equal(parsed.ok, true);
    if (!parsed.ok || !parsed.revision) return;
    assert.equal(parsed.revision.instruction, "把開頭寫短");
    assert.equal(parsed.revision.mode, "structured");
    assert.equal(parsed.revision.subject.length, 180);
    assert.equal(parsed.revision.letter, "現有的信");
  });
});

describe("parseLetterId", () => {
  it("accepts an empty id and a uuid, and rejects anything else", () => {
    assert.deepEqual(parseLetterId(null), { ok: true, id: null });
    assert.deepEqual(parseLetterId(""), { ok: true, id: null });
    assert.deepEqual(parseLetterId(LETTER_ID), { ok: true, id: LETTER_ID });
    assert.equal(parseLetterId("00000000-0000-0000-0000-000000000000").ok, false);
    assert.equal(parseLetterId("not-a-uuid").ok, false);
    assert.equal(parseLetterId(12).ok, false);
  });
});

describe("parseSavedLetter", () => {
  it("keeps model prose, clips lists, and rejects a bad id", () => {
    const facts = Array.from({ length: 9 }, (_, index) => ` fact ${index} `);
    facts[0] = "x".repeat(300);
    const parsed = parseSavedLetter(
      request({
        letterId: LETTER_ID,
        mode: "model",
        subject: "s".repeat(200),
        letter: "L".repeat(8_100),
        email: "Email body",
        usedFacts: ["", 12, ...facts],
        omissions: "nope",
        notice: "n".repeat(600),
      }),
    );
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.value.letterId, LETTER_ID);
    assert.equal(parsed.value.mode, "model");
    assert.equal(parsed.value.subject.length, 180);
    assert.equal(parsed.value.letter.length, 8_000);
    assert.equal(parsed.value.usedFacts.length, 8);
    assert.equal(parsed.value.usedFacts[0]?.length, 240);
    assert.deepEqual(parsed.value.omissions, []);
    assert.equal(parsed.value.notice.length, 500);
    assert.equal(parseSavedLetter(request({ letterId: "bad" })).ok, false);
  });

  it("treats an unknown mode as a structured draft", () => {
    const parsed = parseSavedLetter(request({ mode: "invented" }));
    assert.equal(parsed.ok, true);
    if (parsed.ok) assert.equal(parsed.value.mode, "structured");
  });
});

describe("draftIsGrounded", () => {
  const resume = "Chloe Chan\nRan the quarterly launch calendar for a product used by 1,200 teams.";
  const context = "Lumen Ledger\nOperations Manager\n";

  it("keeps a letter whose sentence openings are ordinary words", () => {
    assert.equal(
      draftIsGrounded(
        resume,
        {
          usedFacts: ["1,200 teams"],
          letter: [
            "Dear Hiring Manager,",
            "",
            "This role at Lumen Ledger fits.",
            "",
            "Previously I ran the quarterly launch calendar for a product used by 1,200 teams.",
            "",
            "Best regards,",
            "Chloe Chan",
          ].join("\n"),
          email: "This note is shorter.\n\nKind regards,\nChloe Chan",
        },
        context,
      ),
      true,
    );
  });

  it("rejects an invented name even when the cited fact is real", () => {
    assert.equal(
      draftIsGrounded(
        resume,
        {
          usedFacts: ["1,200 teams"],
          letter: "I received a Nobel Prize while working at SpaceX in 2019.",
          email: "",
        },
        context,
      ),
      false,
    );
    assert.equal(
      draftIsGrounded(
        resume,
        {
          usedFacts: ["1,200 teams"],
          letter: "Kubernetes is the cluster tool I ran.",
          email: "",
        },
        context,
      ),
      false,
    );
    assert.equal(
      draftIsGrounded(
        resume,
        {
          usedFacts: ["1,200 teams"],
          letter: "SpaceX trained the launch calendar team.",
          email: "",
        },
        context,
      ),
      false,
    );
    assert.equal(
      draftIsGrounded(
        resume,
        {
          usedFacts: ["SpaceX"],
          letter: "I ran the quarterly launch calendar for a product used by 1,200 teams.",
          email: "",
        },
        context,
      ),
      false,
    );
  });

  it("allows a multi-word name from the job description and rejects an invented number", () => {
    const job = [
      "Harbour Cloud is hiring an operations manager.",
      "The team covers University of Hong Kong alumni.",
      "Kubernetes experience running production clusters.",
    ].join("\n");
    assert.equal(
      draftIsGrounded(
        resume,
        {
          usedFacts: ["1,200 teams"],
          letter: "I would like to join Harbour Cloud. I ran the quarterly launch calendar for a product used by 1,200 teams.",
          email: "",
        },
        "",
        job,
      ),
      true,
    );
    assert.equal(
      draftIsGrounded(
        resume,
        {
          usedFacts: ["1,200 teams"],
          letter: "I studied at the University of Hong Kong and supported 1,200 teams.",
          email: "",
        },
        "",
        job,
      ),
      true,
    );
    assert.equal(
      draftIsGrounded(
        resume,
        {
          usedFacts: ["1,200 teams"],
          letter: "I ran the quarterly launch calendar and grew revenue by 45% across 3,000 teams.",
          email: "",
        },
        context,
        job,
      ),
      false,
    );
    assert.equal(
      draftIsGrounded(
        resume,
        {
          usedFacts: ["1,200 teams"],
          letter: "Kubernetes is the cluster tool I ran for 1,200 teams.",
          email: "",
        },
        context,
        job,
      ),
      false,
    );
  });
});
