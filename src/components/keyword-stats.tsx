"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { normalizeKeyword } from "@/lib/keywords";
import { useEffect, useState, type FormEvent } from "react";

type Keyword = { text: string; hits: number };

export function KeywordStats() {
  const [keywords, setKeywords] = useState<Keyword[] | null>(null);
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState("");

  useEffect(() => {
    void load(setKeywords, setError);
  }, []);

  async function add(event: FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || adding) return;
    setAdding(true);
    setError("");
    try {
      const response = await fetch("/api/keywords", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setError(readError(body) ?? "這次沒有存成關鍵字。");
        return;
      }
      const created = readKeyword(body);
      if (!created) {
        setError("這次沒有存成關鍵字。");
        return;
      }
      setKeywords((current) => {
        const list = current ?? [];
        const normalized = normalizeKeyword(created.text);
        if (list.some((item) => normalizeKeyword(item.text) === normalized)) return list;
        return [...list, created].sort(
          (left, right) => right.hits - left.hits || left.text.localeCompare(right.text, "zh-Hant"),
        );
      });
      setDraft("");
    } catch {
      setError("這次沒有存成關鍵字。");
    } finally {
      setAdding(false);
    }
  }

  async function remove(text: string) {
    setPending(text);
    setError("");
    try {
      const response = await fetch("/api/keywords", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setError(readError(body) ?? "這次沒有移除。");
        return;
      }
      setKeywords((current) => (current ?? []).filter((keyword) => keyword.text !== text));
    } catch {
      setError("這次沒有移除。");
    } finally {
      setPending("");
    }
  }

  const totalHits = (keywords ?? []).reduce((sum, item) => sum + item.hits, 0);

  return (
    <div className="grid gap-4">
      <form className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center" onSubmit={(event) => void add(event)}>
        <Input
          value={draft}
          maxLength={80}
          aria-label="新增關鍵字"
          placeholder="輸入關鍵字，例如 TypeScript、SQL、專案管理"
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button type="submit" variant="outline" disabled={adding || !draft.trim()}>
          {adding ? "加入中" : "加入關鍵字"}
        </Button>
      </form>
      {error ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {keywords && keywords.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          已記錄 {keywords.length.toLocaleString("zh-Hant")} 個關鍵字 · 累計投遞命中 {totalHits.toLocaleString("zh-Hant")} 次
        </p>
      ) : null}
      {keywords?.length === 0 ? (
        <p className="text-sm leading-6 text-muted-foreground">
          在上方輸入，或在履歷與職缺說明選取文字後按加入關鍵字。每次撰寫新信件時會自動統計命中次數。
        </p>
      ) : null}
      <ul className="grid gap-2">
        {(keywords ?? []).map((keyword) => (
          <li key={keyword.text} className="flex items-center justify-between gap-3 rounded-lg bg-card px-3 py-2 ring-1 ring-foreground/10">
            <span className="min-w-0">
              <span className="block truncate font-medium">{keyword.text}</span>
              <span className="text-xs text-muted-foreground">投遞命中 {keyword.hits.toLocaleString("zh-Hant")} 次</span>
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={pending === keyword.text}
              onClick={() => void remove(keyword.text)}
            >
              {pending === keyword.text ? "移除中" : "移除"}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

async function load(
  setKeywords: (keywords: Keyword[]) => void,
  setError: (message: string) => void,
) {
  try {
    const response = await fetch("/api/keywords");
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      setError(readError(body) ?? "讀不到關鍵字。");
      setKeywords([]);
      return;
    }
    setKeywords(readKeywords(body));
  } catch {
    setError("讀不到關鍵字。");
    setKeywords([]);
  }
}

function readKeywords(value: unknown): Keyword[] {
  if (!value || typeof value !== "object") return [];
  const keywords = (value as { keywords?: unknown }).keywords;
  if (!Array.isArray(keywords)) return [];
  return keywords
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const text = (item as { text?: unknown }).text;
      const hits = (item as { hits?: unknown }).hits;
      if (typeof text !== "string" || !text) return null;
      return { text, hits: typeof hits === "number" ? hits : 0 };
    })
    .filter((item): item is Keyword => item !== null);
}

function readKeyword(value: unknown): Keyword | null {
  if (!value || typeof value !== "object") return null;
  return readKeywords({ keywords: [(value as { keyword?: unknown }).keyword] })[0] ?? null;
}

function readError(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const error = (value as { error?: unknown }).error;
  return typeof error === "string" ? error : null;
}
