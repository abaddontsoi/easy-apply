import type { ExtensionTokens } from "@/lib/http";
import { clearAuthTokens, readAuthTokens, readServerOrigin, writeAuthTokens } from "@/extension/storage";

const REFRESH_EVENT = "easy-apply:extension-refresh";

let installed = false;
let refreshing: Promise<ExtensionTokens | null> | null = null;

export function triggerExtensionRefresh(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(REFRESH_EVENT));
  }
}

export function onExtensionRefresh(listener: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener(REFRESH_EVENT, listener);
  return () => window.removeEventListener(REFRESH_EVENT, listener);
}

export function installExtensionFetchBridge(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const rawFetch = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const apiPath = relativeApiPath(input);
    if (!apiPath) return rawFetch(input, init);

    const origin = await readServerOrigin();
    const targetUrl = resolveApiTarget(origin, apiPath);
    if (!targetUrl) return rawFetch(input, init);

    if (apiPath === "/api/auth/logout") {
      try {
        const current = await readAuthTokens();
        return await sendApi(rawFetch, targetUrl, input, init, current?.accessToken ?? null);
      } finally {
        await clearAuthTokens();
      }
    }

    const skipAuthHeader =
      apiPath === "/api/auth/login" || apiPath === "/api/auth/signup" || apiPath === "/api/auth/refresh";
    let tokens = skipAuthHeader ? null : await readAuthTokens();
    let refreshedProactively = false;
    if (tokens && !apiPath.startsWith("/api/auth/") && isExpiringSoon(tokens.expiresAt)) {
      refreshedProactively = true;
      tokens = await refreshOnce(rawFetch, origin, tokens.refreshToken);
    }

    let response = await sendApi(rawFetch, targetUrl, input, init, tokens?.accessToken ?? null);

    if (response.status === 401 && !apiPath.startsWith("/api/auth/")) {
      if (refreshedProactively) {
        await clearAuthTokens();
      } else if (tokens?.refreshToken) {
        const renewed = await refreshOnce(rawFetch, origin, tokens.refreshToken);
        if (renewed) {
          response = await sendApi(rawFetch, targetUrl, input, init, renewed.accessToken);
        }
      }
    }

    if ((apiPath === "/api/auth/login" || apiPath === "/api/auth/signup") && response.ok) {
      const cloned = (await response.clone().json().catch(() => null)) as { session?: unknown } | null;
      const saved = parseSessionTokens(cloned?.session);
      if (saved) await writeAuthTokens(saved);
    }

    return response;
  };
}

async function sendApi(
  rawFetch: typeof fetch,
  targetUrl: string,
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  accessToken: string | null,
): Promise<Response> {
  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  if (init?.headers) {
    new Headers(init.headers).forEach((value, key) => headers.set(key, value));
  }
  headers.set("X-Extension-Client", "1");
  if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
  return rawFetch(targetUrl, {
    method: init?.method ?? (input instanceof Request ? input.method : undefined),
    ...init,
    credentials: "omit",
    headers,
  });
}

function resolveApiTarget(origin: string, apiPath: string): string | null {
  try {
    const base = new URL(origin);
    const resolved = new URL(apiPath, base.origin);
    if (resolved.origin !== base.origin || !resolved.pathname.startsWith("/api/")) return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

async function refreshOnce(
  rawFetch: typeof fetch,
  origin: string,
  refreshToken: string,
): Promise<ExtensionTokens | null> {
  if (!refreshing) {
    refreshing = (async () => {
      try {
        const response = await rawFetch(`${origin}/api/auth/refresh`, {
          method: "POST",
          credentials: "omit",
          headers: {
            "content-type": "application/json",
            "x-extension-client": "1",
          },
          body: JSON.stringify({ refreshToken }),
        });
        const body = (await response.json().catch(() => null)) as { session?: unknown } | null;
        const tokens = response.ok ? parseSessionTokens(body?.session) : null;
        if (tokens) {
          await writeAuthTokens(tokens);
          return tokens;
        }
        await clearAuthTokens();
        return null;
      } catch {
        return null;
      } finally {
        refreshing = null;
      }
    })();
  }
  return refreshing;
}

function relativeApiPath(input: RequestInfo | URL): string | null {
  if (typeof input === "string") {
    return input.startsWith("/api/") ? input : null;
  }
  if (input instanceof URL) return null;
  try {
    const url = new URL(input.url);
    if (url.protocol === "chrome-extension:" && url.pathname.startsWith("/api/")) {
      return `${url.pathname}${url.search}`;
    }
  } catch {
    return null;
  }
  return null;
}

function isExpiringSoon(expiresAt: number | null): boolean {
  if (expiresAt === null) return false;
  return expiresAt * 1000 - Date.now() < 60_000;
}

function parseSessionTokens(value: unknown): ExtensionTokens | null {
  if (!value || typeof value !== "object") return null;
  const record = value as { accessToken?: unknown; refreshToken?: unknown; expiresAt?: unknown };
  if (typeof record.accessToken !== "string" || !record.accessToken) return null;
  if (typeof record.refreshToken !== "string" || !record.refreshToken) return null;
  return {
    accessToken: record.accessToken,
    refreshToken: record.refreshToken,
    expiresAt: typeof record.expiresAt === "number" ? record.expiresAt : null,
  };
}
