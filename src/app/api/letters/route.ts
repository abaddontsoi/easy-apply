import { draftIsGrounded, parseSavedLetter } from "@/lib/draft";
import { privateJson, readJson } from "@/lib/http";
import { listLetters, saveLetter } from "@/lib/letters";
import { requireUser } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await requireUser();
  if (session instanceof Response) return session;
  const letters = await listLetters(session);
  if (letters instanceof Response) return letters;
  return privateJson({ letters });
}

export async function POST(request: Request) {
  const session = await requireUser();
  if (session instanceof Response) return session;
  const body = await readJson(request, 80_000);
  if (!body.ok) return body.response;
  const parsed = parseSavedLetter(body.value);
  if (!parsed.ok) return privateJson({ error: parsed.error }, 400);
  const { letterId, ...letter } = parsed.value;
  if (!letterIsGrounded(letter)) {
    return privateJson({ error: "這封信用了履歷和職缺裡沒有的內容，所以沒有存下來。" }, 400);
  }
  const saved = await saveLetter(session, letterId, letter, letter);
  if (saved instanceof Response) return saved;
  return privateJson({ id: saved.id, stored: true });
}

function letterIsGrounded(letter: {
  resume: string;
  jobDescription: string;
  company: string;
  role: string;
  hiringManager: string;
  usedFacts: string[];
  letter: string;
  email: string;
}): boolean {
  return draftIsGrounded(
    letter.resume,
    letter,
    `${letter.company}\n${letter.role}\n${letter.hiringManager}`,
    letter.jobDescription,
  );
}
