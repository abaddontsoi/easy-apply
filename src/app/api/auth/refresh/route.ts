import { extractTokens, privateJson, readJson } from "@/lib/http";
import { createAuthClient, supabaseConfigured } from "@/lib/supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!supabaseConfigured()) {
    return privateJson({ error: "Supabase 尚未設定。" }, 503);
  }
  const body = await readJson(request, 8_000);
  if (!body.ok) return body.response;
  const refreshToken =
    body.value && typeof body.value === "object"
      ? (body.value as { refreshToken?: unknown }).refreshToken
      : null;
  if (typeof refreshToken !== "string" || !refreshToken.trim() || refreshToken.length > 4_096) {
    return privateJson({ error: "請重新登入。" }, 400);
  }
  const supabase = await createAuthClient();
  if (!supabase || typeof supabase.auth.refreshSession !== "function") {
    return privateJson({ error: "Supabase 尚未設定。" }, 503);
  }
  const { data, error } = await supabase.auth.refreshSession({ refresh_token: refreshToken.trim() });
  const tokens = extractTokens(data.session);
  if (error || !data.user?.email || !tokens) {
    return privateJson({ error: "登入已過期，請重新登入。" }, 401);
  }
  return privateJson({ email: data.user.email, session: tokens });
}
