import { EMPTY_KEYS } from "@/lib/credentials";
import { privateJson } from "@/lib/http";
import { providerStatus } from "@/lib/models";
import { requireUser } from "@/lib/session";
import { supabaseConfigurationIssues, supabaseConfigured } from "@/lib/supabase";
import { loadUserKeys } from "@/lib/user-keys";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  if (!supabaseConfigured()) {
    return privateJson({
      configured: false,
      authenticated: false,
      issues: supabaseConfigurationIssues(),
    });
  }
  const session = await requireUser();
  if (session instanceof Response) {
    return privateJson({ configured: true, authenticated: false });
  }
  const loaded = await loadUserKeys(session);
  return privateJson({
    configured: true,
    authenticated: true,
    email: session.email,
    providers: providerStatus(loaded.ok ? loaded.keys : EMPTY_KEYS),
    keyWarning: loaded.ok || loaded.missing ? "" : "讀不到你的金鑰，這次不會改用系統金鑰。",
  });
}
