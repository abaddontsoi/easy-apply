import { resolveModelKey } from "@/lib/credentials";
import { privateJson, readJson } from "@/lib/http";
import { ModelError, structureJobWithModel } from "@/lib/models";
import { UnauthenticatedError, requireUser } from "@/lib/session";
import { parseStructureInput } from "@/lib/structure-job";
import { keysForRequest } from "@/lib/user-keys";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const EMPTY_FIELDS = { company: "", role: "", description: "" };

export async function POST(request: Request) {
  const session = await requireUser();
  if (session instanceof Response) return session;
  const keys = await keysForRequest(session);
  if (keys instanceof Response) return keys;

  const body = await readJson(request, 80_000);
  if (!body.ok) return body.response;
  const parsed = parseStructureInput(body.value);
  if (!parsed.ok) return privateJson({ error: parsed.error }, 400);

  if (!resolveModelKey(parsed.provider, keys).value) return privateJson(EMPTY_FIELDS);

  try {
    return privateJson(await structureJobWithModel(parsed.text, parsed.provider, keys));
  } catch (error) {
    if (error instanceof UnauthenticatedError) return privateJson({ error: "請先登入。" }, 401);
    if (error instanceof ModelError && error.code === "unauthorized") return privateJson(EMPTY_FIELDS);
    return privateJson(EMPTY_FIELDS);
  }
}
