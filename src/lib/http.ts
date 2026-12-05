export const EXTENSION_ID = "koamkbinagcjkoajmgfbdelohealfdpo";
const EXTENSION_ID_PATTERN = /^[a-p]{32}$/;

export function isExtensionOrigin(origin: string | null): origin is string {
  if (typeof origin !== "string") return false;
  const configured = process.env.CHROME_EXTENSION_ID?.trim();
  const allowedId = configured && EXTENSION_ID_PATTERN.test(configured) ? configured : EXTENSION_ID;
  return origin === `chrome-extension://${allowedId}`;
}

export type ExtensionTokens = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number | null;
};

export function readExtensionTokens(request: Request, session: unknown): ExtensionTokens | undefined {
  if (request.headers.get("x-extension-client") !== "1") return undefined;
  return extractTokens(session);
}

export function extractTokens(session: unknown): ExtensionTokens | undefined {
  if (!session || typeof session !== "object") return undefined;
  const record = session as { access_token?: unknown; refresh_token?: unknown; expires_at?: unknown };
  if (typeof record.access_token !== "string" || !record.access_token) return undefined;
  if (typeof record.refresh_token !== "string" || !record.refresh_token) return undefined;
  return {
    accessToken: record.access_token,
    refreshToken: record.refresh_token,
    expiresAt: typeof record.expires_at === "number" ? record.expires_at : null,
  };
}

export function privateJson(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: { "cache-control": "private, no-store" },
  });
}

export async function readJson(
  request: Request,
  maxLength: number,
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  try {
    const raw = await request.text();
    if (raw.length > maxLength) {
      return { ok: false, response: privateJson({ error: "內容太長，請剪短履歷或職缺說明。" }, 413) };
    }
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false, response: privateJson({ error: "請送出完整的內容。" }, 400) };
  }
}
