import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  DEFAULT_GEMINI_RETRIES,
  EMPTY_KEYS,
  describeKeys,
  maskSecret,
  parseKeyPatch,
  resolveModelKey,
  resolveOwnedSecret,
} from "./credentials";

const KEYS = ["XAI_API_KEY", "GEMINI_API_KEY"] as const;
const saved = new Map<string, string | undefined>();

describe("credentials", () => {
  afterEach(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    saved.clear();
  });

  it("masks only the last four characters", () => {
    assert.equal(maskSecret("grok-user-key-1234"), "••••1234");
    assert.equal(maskSecret("   "), "");
  });

  it("accepts a new key, a cleared key, and rejects a broken key", () => {
    const savedKey = parseKeyPatch({ grok: "  grok-user-key-1234  ", gemini: "" });
    assert.equal(savedKey.ok, true);
    if (!savedKey.ok) return;
    assert.deepEqual(savedKey.patch, { grok: "grok-user-key-1234", gemini: "" });

    const cleared = parseKeyPatch({ gemini: null });
    assert.equal(cleared.ok, true);
    if (!cleared.ok) return;
    assert.deepEqual(cleared.patch, { gemini: "" });

    const retriesOnly = parseKeyPatch({ geminiRetries: 0 });
    assert.equal(retriesOnly.ok, true);
    if (!retriesOnly.ok) return;
    assert.deepEqual(retriesOnly.patch, { geminiRetries: 0 });

    const combined = parseKeyPatch({ gemini: "gemini-user-key-1234", geminiRetries: 5 });
    assert.equal(combined.ok, true);
    if (!combined.ok) return;
    assert.deepEqual(combined.patch, { gemini: "gemini-user-key-1234", geminiRetries: 5 });

    assert.equal(parseKeyPatch({}).ok, false);
    assert.equal(parseKeyPatch({ grok: "short" }).ok, false);
    assert.equal(parseKeyPatch({ grok: "has a space inside" }).ok, false);
    assert.equal(parseKeyPatch({ gemini: 12 }).ok, false);
    assert.equal(parseKeyPatch({ geminiRetries: -1 }).ok, false);
    assert.equal(parseKeyPatch({ geminiRetries: 11 }).ok, false);
    assert.equal(parseKeyPatch({ geminiRetries: 1.5 }).ok, false);
    assert.equal(parseKeyPatch({ geminiRetries: "3" }).ok, false);
  });

  it("uses a saved key and ignores an environment key", () => {
    remember();
    process.env.XAI_API_KEY = "system-grok-key";
    process.env.GEMINI_API_KEY = "system-gemini-key";
    assert.deepEqual(resolveModelKey("grok", { grok: "user-grok-key", gemini: "" }), {
      value: "user-grok-key",
      source: "user",
    });
    assert.deepEqual(resolveModelKey("gemini", { grok: "user-grok-key", gemini: "" }), {
      value: "",
      source: "none",
    });
    assert.deepEqual(resolveOwnedSecret("", undefined), { value: "", source: "none" });
    assert.deepEqual(resolveOwnedSecret("bad token", "system-gemini-key"), { value: "", source: "user" });
  });

  it("describes a saved key with a mask and hides the system key", () => {
    remember();
    process.env.XAI_API_KEY = "system-grok-key";
    delete process.env.GEMINI_API_KEY;
    assert.equal(EMPTY_KEYS.geminiRetries, DEFAULT_GEMINI_RETRIES);
    assert.equal(DEFAULT_GEMINI_RETRIES, 3);
    const view = describeKeys({ grok: "grok-user-key-1234", gemini: "" });
    assert.deepEqual(view.grok, { source: "user", mask: "••••1234" });
    assert.deepEqual(view.gemini, { source: "none", mask: "" });
    assert.equal(view.geminiRetries, 3);
    assert.equal(describeKeys({ grok: "", gemini: "", geminiRetries: 6 }).geminiRetries, 6);
    assert.equal(JSON.stringify(view).includes("system-grok-key"), false);
    assert.equal(JSON.stringify(view).includes("grok-user-key-1234"), false);
  });
});

function remember(): void {
  for (const key of KEYS) {
    if (!saved.has(key)) saved.set(key, process.env[key]);
  }
}
