import { AppShell } from "@/components/app-shell";
import { Desk } from "@/components/desk";
import { JobSearch } from "@/components/job-search";
import { KeywordStats } from "@/components/keyword-stats";
import { ResumeForm, type ResumeInitial } from "@/components/resume-form";
import { SettingsForm } from "@/components/settings-form";
import { Button } from "@/components/ui/button";
import { ExtensionGate, ServerOriginForm, type ReadySession } from "@/extension/extension-gate";
import { navigateHash, usePathname } from "@/extension/navigation-shim";
import { CAPTURED_JOB_STORAGE_KEY, takeCapturedJob, takeDeskHandoff } from "@/extension/storage";
import { preferredCaptureProvider, structureCapturedJob } from "@/extension/structure-capture";
import { captureActiveTabJob } from "@/extension/tab-capture";
import { DEFAULT_GEMINI_RETRIES, normalizeGeminiRetries, type SettingsView } from "@/lib/credentials";
import type { Provider } from "@/lib/draft";
import { storeSelectedJob } from "@/lib/selected-job";
import { ScanText } from "lucide-react";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./extension.css";

function DeskExtensionRoot() {
  return <ExtensionGate>{(session) => <DeskRouter session={session} />}</ExtensionGate>;
}

function DeskRouter({ session }: { session: ReadySession }) {
  const pathname = usePathname();

  useEffect(() => {
    function applyJob(pending: { company: string; role: string; text: string } | null) {
      if (!pending) return;
      storeSelectedJob(pending);
      navigateHash("/");
    }
    void (async () => {
      const handed = await takeDeskHandoff();
      if (handed) {
        applyJob(handed);
        return;
      }
      applyJob(await takeCapturedJob());
    })();
    if (typeof chrome === "undefined" || !chrome.storage?.onChanged) return;
    const listener = (changes: Record<string, unknown>, area: string) => {
      if (area === "local" && CAPTURED_JOB_STORAGE_KEY in changes) {
        void takeCapturedJob().then((pending) => applyJob(pending));
      }
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, []);

  if (pathname === "/jobs") {
    return (
      <AppShell email={session.email} note={session.keyWarning}>
        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto grid w-full max-w-3xl gap-4 px-4 py-6 sm:px-5">
            <div>
              <h1 className="font-serif text-3xl leading-none tracking-tight">職缺連結</h1>
              <p className="mt-2 text-sm leading-6 text-muted-foreground">
                可直接從另一個開啟中的招聘分頁擷取職缺，或貼上 JobsDB 職缺頁連結。
              </p>
            </div>
            <TabCaptureCard provider={preferredCaptureProvider(session.providers)} />
            <JobSearch />
          </div>
        </main>
      </AppShell>
    );
  }

  if (pathname === "/stats") {
    return (
      <AppShell email={session.email} note={session.keyWarning}>
        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto grid w-full max-w-3xl gap-4 px-4 py-6 sm:px-5">
            <h1 className="font-serif text-3xl leading-none tracking-tight">統計</h1>
            <KeywordStats />
          </div>
        </main>
      </AppShell>
    );
  }

  if (pathname === "/settings") {
    return <ExtensionSettingsView session={session} />;
  }

  return <Desk email={session.email} providers={session.providers} keyWarning={session.keyWarning} />;
}

function TabCaptureCard({ provider }: { provider: Provider }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function capture() {
    setBusy(true);
    setError("");
    try {
      const outcome = await structureCapturedJob(await captureActiveTabJob(), provider);
      if (!outcome.ok) {
        setError(outcome.error);
        return;
      }
      storeSelectedJob(outcome.job);
      navigateHash("/");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="grid gap-2.5 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-serif text-xl">擷取瀏覽器職缺分頁</h2>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            讀取最近聚焦的招聘分頁（支援 JobsDB、LinkedIn、JSON-LD 招聘頁與選取文字），並帶入新信件。
          </p>
        </div>
        <Button type="button" onClick={() => void capture()} disabled={busy}>
          <ScanText />
          {busy ? "擷取中…" : "擷取職缺分頁"}
        </Button>
      </div>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </section>
  );
}

function ExtensionSettingsView({ session }: { session: ReadySession }) {
  const [loaded, setLoaded] = useState<{
    resume: ResumeInitial | null;
    resumeWarning: string;
    keys: SettingsView;
    keysWarning: string;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [resumeRes, settingsRes] = await Promise.all([
        fetch("/api/resume").catch(() => null),
        fetch("/api/settings").catch(() => null),
      ]);
      if (cancelled) return;
      const resumeBody = (await resumeRes?.json().catch(() => null)) as {
        resume?: { text?: string; filename?: string; hasFile?: boolean; truncated?: boolean } | null;
      } | null;
      const settingsBody = (await settingsRes?.json().catch(() => null)) as SettingsView | null;
      const rawResume = resumeBody?.resume;
      const resume: ResumeInitial | null =
        rawResume && typeof rawResume.text === "string"
          ? {
              text: rawResume.text,
              filename: typeof rawResume.filename === "string" ? rawResume.filename : "",
              hasFile: Boolean(rawResume.hasFile),
              truncated: Boolean(rawResume.truncated),
            }
          : null;
      const keys: SettingsView =
        settingsBody && settingsBody.grok && settingsBody.gemini
          ? { ...settingsBody, geminiRetries: normalizeGeminiRetries(settingsBody.geminiRetries) }
          : {
              grok: { source: "none", mask: "" },
              gemini: { source: "none", mask: "" },
              geminiRetries: DEFAULT_GEMINI_RETRIES,
            };
      setLoaded({
        resume,
        resumeWarning: resumeRes?.ok ? "" : "讀不到履歷。",
        keys,
        keysWarning: settingsRes?.ok ? "" : session.keyWarning,
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [session.keyWarning]);

  return (
    <AppShell email={session.email} note={session.keyWarning}>
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid w-full max-w-3xl gap-6 px-4 py-6 sm:px-5">
          <h1 className="font-serif text-3xl leading-none tracking-tight">設定</h1>
          {loaded ? (
            <>
              <ResumeForm initial={loaded.resume} warning={loaded.resumeWarning} />
              <SettingsForm initial={loaded.keys} warning={loaded.keysWarning} />
            </>
          ) : (
            <p className="text-sm text-muted-foreground">正在讀取設定…</p>
          )}
          <ServerOriginForm initialOrigin={session.serverOrigin} onSaved={session.onOriginSaved} />
        </div>
      </main>
    </AppShell>
  );
}

const container = document.getElementById("root");
if (container) {
  createRoot(container).render(<DeskExtensionRoot />);
}
