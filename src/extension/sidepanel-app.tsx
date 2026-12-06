import { KeywordArea, KeywordBook, KeywordText, useKeywords } from "@/components/keyword-book";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ExtensionGate, ServerOriginForm, type ReadySession } from "@/extension/extension-gate";
import { triggerExtensionRefresh } from "@/extension/api-bridge";
import { CAPTURED_JOB_STORAGE_KEY, stageFullDeskJob, takeCapturedJob } from "@/extension/storage";
import { structureCapturedJob } from "@/extension/structure-capture";
import { captureActiveTabJob } from "@/extension/tab-capture";
import type { DraftOutput, Format, Language, Length, Provider, Tone } from "@/lib/draft";
import { matchingKeywords } from "@/lib/keywords";
import { SAMPLE_COMPANY, SAMPLE_JOB, SAMPLE_ROLE } from "@/lib/sample";
import { cn } from "@/lib/utils";
import { Copy, Download, ExternalLink, PenLine, ScanText } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import "./extension.css";

const TONE_ITEMS: Record<Tone, string> = {
  professional: "穩重",
  warm: "誠懇",
  confident: "自信",
  direct: "直白",
};
const LENGTH_ITEMS: Record<Length, string> = {
  email: "短電郵",
  letter: "標準信",
  detailed: "較完整",
};
const LANGUAGE_ITEMS: Record<Language, string> = {
  en: "English",
  "zh-Hant": "繁體中文",
};
const FORMAT_ITEMS: Record<Format, string> = {
  letter: "求職信",
  email: "應徵電郵",
  both: "信和電郵",
};

type Pane = "letter" | "email";

function SidePanelRoot() {
  return <ExtensionGate>{(session) => <SidePanelDesk session={session} />}</ExtensionGate>;
}

function SidePanelDesk({ session }: { session: ReadySession }) {
  const [resume, setResume] = useState("");
  const [resumeExpanded, setResumeExpanded] = useState(false);
  const [jobDescription, setJobDescription] = useState("");
  const [company, setCompany] = useState("");
  const [role, setRole] = useState("");
  const [hiringManager, setHiringManager] = useState("");
  const [tone, setTone] = useState<Tone>("professional");
  const [length, setLength] = useState<Length>("letter");
  const [language, setLanguage] = useState<Language>("en");
  const [format, setFormat] = useState<Format>("both");
  const [provider, setProvider] = useState<Provider>(
    session.providers.grok || !session.providers.gemini ? "grok" : "gemini",
  );
  const [writtenWith, setWrittenWith] = useState<Provider>("grok");
  const [letterId, setLetterId] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState("");
  const [captureNote, setCaptureNote] = useState("");
  const [result, setResult] = useState<DraftOutput | null>(null);
  const [letter, setLetter] = useState("");
  const [emailBody, setEmailBody] = useState("");
  const [subject, setSubject] = useState("");
  const [instruction, setInstruction] = useState("");
  const [pane, setPane] = useState<Pane>("letter");
  const [copied, setCopied] = useState(false);
  const [copiedSubject, setCopiedSubject] = useState(false);
  const [showOriginSettings, setShowOriginSettings] = useState(false);

  const providerItems: Record<Provider, string> = {
    grok: session.providers.grok ? "Grok" : "Grok（未連接）",
    gemini: session.providers.gemini ? "Gemini" : "Gemini（未連接）",
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const response = await fetch("/api/resume");
      const body = (await response.json().catch(() => null)) as { resume?: { text?: unknown } } | null;
      if (cancelled || !response.ok || typeof body?.resume?.text !== "string") return;
      setResume(body.resume.text);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    async function consumePending() {
      const pending = await takeCapturedJob();
      if (!pending) return;
      setLetterId(null);
      setCompany(pending.company);
      setRole(pending.role);
      setJobDescription(pending.text);
      setCaptureNote("已帶入選取的職缺文字。");
    }
    void consumePending();
    if (typeof chrome === "undefined" || !chrome.storage?.onChanged) return;
    const onChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === "local" && CAPTURED_JOB_STORAGE_KEY in changes) {
        void consumePending();
      }
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, []);

  async function captureTab() {
    setError("");
    setCaptureNote("");
    setCapturing(true);
    try {
      const outcome = await structureCapturedJob(await captureActiveTabJob(), provider);
      if (!outcome.ok) {
        setError(outcome.error);
        return;
      }
      setLetterId(null);
      setCompany(outcome.job.company);
      setRole(outcome.job.role);
      setJobDescription(outcome.job.text);
      setResult(null);
      setLetter("");
      setEmailBody("");
      setSubject("");
      setCaptureNote(
        outcome.job.role || outcome.job.company
          ? `已擷取：${[outcome.job.company, outcome.job.role].filter(Boolean).join(" · ")}`
          : "已從目前分頁擷取職缺內容。",
      );
    } finally {
      setCapturing(false);
    }
  }

  async function openDeskTab(hash = "/") {
    if (jobDescription.trim()) {
      await stageFullDeskJob({ company, role, text: jobDescription });
    }
    const targetUrl =
      typeof chrome !== "undefined" && chrome.runtime?.getURL
        ? chrome.runtime.getURL(`desk.html#${hash}`)
        : `desk.html#${hash}`;
    if (typeof chrome !== "undefined" && chrome.tabs?.create) {
      await chrome.tabs.create({ url: targetUrl, active: true });
      return;
    }
    window.open(targetUrl, "_blank");
  }

  function payload() {
    return {
      resume,
      jobDescription,
      company,
      role,
      hiringManager,
      tone,
      length,
      language,
      format,
      provider,
      letterId,
      subject,
      letter,
      email: emailBody,
      usedFacts: result?.usedFacts ?? [],
      omissions: result?.omissions ?? [],
      mode: result?.mode ?? "structured",
      notice: result?.notice ?? "",
    };
  }

  async function sendDraft(body: Record<string, unknown>): Promise<boolean> {
    setError("");
    setLoading(true);
    try {
      const response = await fetch("/api/draft", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await response.json().catch(() => null)) as
        | (DraftOutput & { id?: string | null; saveError?: string; provider?: Provider; error?: string })
        | null;
      if (response.status === 401) {
        triggerExtensionRefresh();
        return false;
      }
      if (!response.ok || !data || typeof data.letter !== "string" || typeof data.email !== "string") {
        setError(typeof data?.error === "string" ? data.error : "這次沒有寫成。");
        return false;
      }
      setResult(data);
      setWrittenWith(data.provider === "grok" || data.provider === "gemini" ? data.provider : provider);
      setLetter(data.letter);
      setEmailBody(data.email);
      setSubject(data.subject);
      setPane(data.letter ? "letter" : "email");
      if (data.id) setLetterId(data.id);
      if (data.saveError) setError(data.saveError);
      return true;
    } catch {
      setError("連不上撰寫服務。");
      return false;
    } finally {
      setLoading(false);
    }
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    await sendDraft(payload());
  }

  async function revise() {
    const text = instruction.trim();
    if (!text || loading) return;
    const ok = await sendDraft({ ...payload(), instruction: text });
    if (ok) setInstruction("");
  }

  async function saveCurrent() {
    setError("");
    setSaving(true);
    try {
      const response = await fetch(letterId ? `/api/letters/${letterId}` : "/api/letters", {
        method: letterId ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload()),
      });
      const body = (await response.json().catch(() => null)) as { id?: unknown; error?: unknown } | null;
      if (!response.ok) {
        setError(typeof body?.error === "string" ? body.error : "沒有存進 Supabase。");
        return;
      }
      if (typeof body?.id === "string") setLetterId(body.id);
      setSavedNotice(true);
      window.setTimeout(() => setSavedNotice(false), 2500);
    } catch {
      setError("沒有存進 Supabase。");
    } finally {
      setSaving(false);
    }
  }

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    triggerExtensionRefresh();
  }

  function loadSample() {
    setCompany(SAMPLE_COMPANY);
    setRole(SAMPLE_ROLE);
    setJobDescription(SAMPLE_JOB);
    setError("");
    setCaptureNote("已載入範例職缺。");
  }

  const showLetter = Boolean(letter);
  const showEmail = Boolean(emailBody);
  const activePane: Pane = showLetter && showEmail ? pane : showEmail ? "email" : "letter";
  const activeText =
    activePane === "email"
      ? `${language === "zh-Hant" ? "主旨" : "Subject"}: ${subject}\n\n${emailBody}`.trim()
      : letter;

  return (
    <KeywordBook>
      <div className="flex min-h-dvh flex-col bg-background text-foreground">
        <header className="sticky top-0 z-20 flex items-center justify-between gap-2 border-b border-border/80 bg-background/95 px-3.5 py-2.5 backdrop-blur">
          <div className="flex items-center gap-2.5">
            <div
              aria-hidden
              className="grid size-8 shrink-0 place-items-center rounded-md bg-primary font-serif text-sm text-primary-foreground"
            >
              函
            </div>
            <span className="font-serif text-lg leading-none tracking-tight">函箋</span>
          </div>
          <Button type="button" size="sm" variant="outline" onClick={() => void openDeskTab("/")}>
            <ExternalLink />
            展開完整書桌
          </Button>
        </header>

        <main className="grid flex-1 content-start gap-3.5 px-3.5 py-3.5">
          <section className="grid gap-2 rounded-xl bg-card p-3.5 ring-1 ring-foreground/10">
            <div className="flex items-center justify-between gap-2">
              <Button type="button" className="flex-1" disabled={capturing} onClick={() => void captureTab()}>
                <ScanText />
                {capturing ? "正在讀取目前分頁…" : "擷取目前分頁職缺"}
              </Button>
              <Button type="button" variant="outline" onClick={loadSample}>
                範例
              </Button>
            </div>
            <p className="text-xs leading-5 text-muted-foreground">
              {captureNote || "打開 JobsDB、LinkedIn 或招聘頁，按上方按鈕即可帶入職位、公司與職缺內容。"}
            </p>
          </section>

          <form className="grid gap-3 rounded-xl bg-card p-3.5 ring-1 ring-foreground/10" onSubmit={(event) => void onSubmit(event)}>
            <div className="grid gap-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium">履歷</span>
                <div className="flex items-center gap-2.5">
                  {resume.length > 140 ? (
                    <button
                      type="button"
                      className="text-xs text-muted-foreground underline-offset-4 hover:underline"
                      onClick={() => setResumeExpanded((open) => !open)}
                    >
                      {resumeExpanded ? "收起" : "展開"}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="text-xs text-muted-foreground underline-offset-4 hover:underline"
                    onClick={() => void openDeskTab("/settings")}
                  >
                    設定履歷與金鑰
                  </button>
                </div>
              </div>
              {resume ? (
                <KeywordText
                  text={resume}
                  className={cn(
                    "text-xs leading-5 whitespace-pre-wrap text-muted-foreground",
                    !resumeExpanded && "line-clamp-3",
                  )}
                />
              ) : (
                <p className="text-xs leading-5 text-destructive">
                  尚未儲存履歷。請按「設定履歷與金鑰」上傳或貼上履歷。
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="grid gap-1">
                <Label htmlFor="sp-company" className="text-xs">公司</Label>
                <Input
                  id="sp-company"
                  value={company}
                  maxLength={120}
                  placeholder="可不填"
                  onChange={(event) => setCompany(event.target.value)}
                />
              </div>
              <div className="grid gap-1">
                <Label htmlFor="sp-role" className="text-xs">職位</Label>
                <Input
                  id="sp-role"
                  value={role}
                  maxLength={120}
                  placeholder="可不填"
                  onChange={(event) => setRole(event.target.value)}
                />
              </div>
            </div>

            <div className="grid gap-1">
              <Label htmlFor="sp-manager" className="text-xs">收件人</Label>
              <Input
                id="sp-manager"
                value={hiringManager}
                maxLength={120}
                placeholder="知道姓名再填，否則用敬啟者"
                onChange={(event) => setHiringManager(event.target.value)}
              />
            </div>

            <div className="grid gap-1">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="sp-job" className="text-xs">職缺說明</Label>
                <span className="text-xs text-muted-foreground">
                  {jobDescription.length.toLocaleString("zh-Hant")} / 20,000
                </span>
              </div>
              <KeywordArea
                id="sp-job"
                value={jobDescription}
                maxLength={20000}
                onChange={(event) => setJobDescription(event.target.value)}
                placeholder="擷取目前分頁，或直接貼上職缺說明。"
                className="field-sizing-fixed min-h-28 w-full max-w-full resize-y"
              />
              <SidePanelKeywordMatches jobDescription={jobDescription} />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <MiniChoice label="模型" value={provider} items={providerItems} onChange={setProvider} />
              <MiniChoice label="語氣" value={tone} items={TONE_ITEMS} onChange={setTone} />
              <MiniChoice label="篇幅" value={length} items={LENGTH_ITEMS} onChange={setLength} />
              <MiniChoice label="語言" value={language} items={LANGUAGE_ITEMS} onChange={setLanguage} />
              <div className="col-span-2">
                <MiniChoice label="產出" value={format} items={FORMAT_ITEMS} onChange={setFormat} />
              </div>
            </div>

            {error ? (
              <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {error}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" className="flex-1" disabled={loading}>
                <PenLine />
                {loading ? "正在對照履歷與職缺…" : "撰寫並儲存"}
              </Button>
              {result || letterId ? (
                <Button type="button" variant="outline" disabled={saving} onClick={() => void saveCurrent()}>
                  {saving ? "儲存中" : "只儲存"}
                </Button>
              ) : null}
              {savedNotice ? <span className="text-xs text-muted-foreground">已儲存</span> : null}
            </div>
          </form>

          {result ? (
            <section aria-live="polite" className="grid gap-3 rounded-xl bg-card p-3.5 ring-1 ring-foreground/10">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-serif text-lg">文稿</h2>
                <Badge variant={result.mode === "model" ? "default" : "secondary"}>
                  {result.mode === "model" ? (writtenWith === "grok" ? "Grok" : "Gemini") : "結構草稿"}
                </Badge>
              </div>
              {result.notice ? (
                <p className="rounded-lg bg-accent px-3 py-2 text-xs leading-5 text-accent-foreground">
                  {result.notice}
                </p>
              ) : null}
              {showEmail ? (
                <div className="grid gap-1">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="sp-subject" className="text-xs">主旨</Label>
                    {subject.trim() ? (
                      <button
                        type="button"
                        className="text-xs text-muted-foreground underline-offset-4 hover:underline"
                        onClick={() => void copyToClipboard(subject, setCopiedSubject)}
                      >
                        {copiedSubject ? "已複製主旨" : "複製主旨"}
                      </button>
                    ) : null}
                  </div>
                  <Input id="sp-subject" value={subject} onChange={(event) => setSubject(event.target.value)} />
                </div>
              ) : null}

              {showLetter && showEmail ? (
                <Tabs value={pane} onValueChange={(value) => setPane(value === "email" ? "email" : "letter")}>
                  <TabsList className="w-full">
                    <TabsTrigger value="letter" className="flex-1">求職信</TabsTrigger>
                    <TabsTrigger value="email" className="flex-1">應徵電郵</TabsTrigger>
                  </TabsList>
                  <TabsContent value="letter" className="pt-2">
                    <Textarea
                      id="sp-letter"
                      value={letter}
                      onChange={(event) => setLetter(event.target.value)}
                      className="letter-sheet field-sizing-fixed min-h-60 w-full resize-y px-3.5 py-3 font-serif text-sm leading-6"
                    />
                  </TabsContent>
                  <TabsContent value="email" className="pt-2">
                    <Textarea
                      id="sp-email"
                      value={emailBody}
                      onChange={(event) => setEmailBody(event.target.value)}
                      className="letter-sheet field-sizing-fixed min-h-48 w-full resize-y px-3.5 py-3 font-serif text-sm leading-6"
                    />
                  </TabsContent>
                </Tabs>
              ) : (
                <Textarea
                  id={showLetter ? "sp-letter" : "sp-email"}
                  value={showLetter ? letter : emailBody}
                  onChange={(event) => (showLetter ? setLetter(event.target.value) : setEmailBody(event.target.value))}
                  className="letter-sheet field-sizing-fixed min-h-60 w-full resize-y px-3.5 py-3 font-serif text-sm leading-6"
                />
              )}

              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => void copyToClipboard(activeText, setCopied)}>
                  <Copy />
                  {copied ? "已複製" : "複製"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => downloadText(activePane === "email" ? "application-email.txt" : "cover-letter.txt", activeText)}
                >
                  <Download />
                  下載
                </Button>
              </div>

              <div className="grid gap-1.5 border-t border-border/60 pt-2.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="sp-instruction" className="text-xs">修改指示</Label>
                  <span className="text-xs text-muted-foreground">{instruction.trim().length} / 300</span>
                </div>
                <Textarea
                  id="sp-instruction"
                  value={instruction}
                  maxLength={300}
                  placeholder="例如把開頭寫短，語氣更直接。"
                  onChange={(event) => setInstruction(event.target.value)}
                  onKeyDown={(event) => {
                    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                      event.preventDefault();
                      void revise();
                    }
                  }}
                  className="field-sizing-fixed min-h-16 w-full resize-y text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={loading || !instruction.trim()}
                  onClick={() => void revise()}
                >
                  按指示改寫
                </Button>
              </div>
            </section>
          ) : null}

          {showOriginSettings ? (
            <ServerOriginForm initialOrigin={session.serverOrigin} onSaved={session.onOriginSaved} />
          ) : null}
        </main>

        <footer className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-border/80 px-3.5 py-2.5 text-xs text-muted-foreground">
          <span className="max-w-40 truncate">{session.email}</span>
          <div className="flex items-center gap-3">
            <button type="button" className="hover:underline" onClick={() => void openDeskTab("/stats")}>
              統計
            </button>
            <button type="button" className="hover:underline" onClick={() => setShowOriginSettings((v) => !v)}>
              伺服器
            </button>
            <button type="button" className="hover:underline" onClick={() => void logout()}>
              登出
            </button>
          </div>
        </footer>
      </div>
    </KeywordBook>
  );
}

function SidePanelKeywordMatches({ jobDescription }: { jobDescription: string }) {
  const keywords = useKeywords();
  if (keywords.length === 0 || !jobDescription.trim()) return null;
  const matched = matchingKeywords(jobDescription, keywords);
  if (matched.length === 0) return null;
  return (
    <p className="text-xs leading-5 text-muted-foreground">
      職缺出現的關鍵字：{matched.map((item) => item.text).join("、")}
    </p>
  );
}

function MiniChoice<T extends string>({
  label,
  value,
  items,
  onChange,
}: {
  label: string;
  value: T;
  items: Record<T, string>;
  onChange: (value: T) => void;
}) {
  return (
    <div className="grid min-w-0 gap-1">
      <Label className="text-xs">{label}</Label>
      <Select
        value={value}
        items={items}
        onValueChange={(next) => {
          if (typeof next === "string" && next in items) onChange(next as T);
        }}
      >
        <SelectTrigger className="h-8 w-full min-w-0 text-xs">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {(Object.entries(items) as [T, string][]).map(([itemValue, itemLabel]) => (
            <SelectItem key={itemValue} value={itemValue}>
              {itemLabel}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

async function copyToClipboard(text: string, setCopied: (value: boolean) => void) {
  try {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  } catch {
    setCopied(false);
  }
}

function downloadText(filename: string, text: string) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

const container = document.getElementById("root");
if (container) {
  createRoot(container).render(<SidePanelRoot />);
}
