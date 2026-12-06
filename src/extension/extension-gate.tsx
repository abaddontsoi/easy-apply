import { AuthScreen } from "@/components/auth-screen";
import { SetupScreen } from "@/components/setup-screen";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { installExtensionFetchBridge, onExtensionRefresh, triggerExtensionRefresh } from "@/extension/api-bridge";
import {
  DEFAULT_SERVER_ORIGIN,
  clearAuthTokens,
  readServerOrigin,
  writeServerOrigin,
} from "@/extension/storage";
import type { ProviderStatus } from "@/lib/models";
import type { SetupIssue } from "@/lib/supabase-env";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";

installExtensionFetchBridge();

export type ReadySession = {
  email: string;
  providers: ProviderStatus;
  keyWarning: string;
  serverOrigin: string;
  onOriginSaved: (nextOrigin: string) => void;
};

type BootState =
  | { status: "loading"; serverOrigin: string }
  | { status: "unreachable"; serverOrigin: string }
  | { status: "unconfigured"; serverOrigin: string; providers: ProviderStatus; issues: SetupIssue[] }
  | { status: "signed_out"; serverOrigin: string }
  | { status: "ready"; session: ReadySession };

export function ExtensionGate({ children }: { children: (session: ReadySession) => ReactNode }) {
  const [state, setState] = useState<BootState>({ status: "loading", serverOrigin: DEFAULT_SERVER_ORIGIN });

  const loadSession = useCallback(async () => {
    const serverOrigin = await readServerOrigin();
    try {
      const response = await fetch("/api/auth/session");
      const body = (await response.json().catch(() => null)) as {
        configured?: unknown;
        authenticated?: unknown;
        email?: unknown;
        providers?: ProviderStatus;
        keyWarning?: unknown;
        issues?: SetupIssue[];
      } | null;
      if (!response.ok || !body || typeof body !== "object") {
        setState({ status: "unreachable", serverOrigin });
        return;
      }
      if (body.configured === false) {
        setState({
          status: "unconfigured",
          serverOrigin,
          providers: body.providers ?? { grok: false, gemini: false },
          issues: Array.isArray(body.issues) ? body.issues : [],
        });
        return;
      }
      if (body.authenticated !== true || typeof body.email !== "string") {
        setState({ status: "signed_out", serverOrigin });
        return;
      }
      setState({
        status: "ready",
        session: {
          email: body.email,
          providers: body.providers ?? { grok: false, gemini: false },
          keyWarning: typeof body.keyWarning === "string" ? body.keyWarning : "",
          serverOrigin,
          onOriginSaved: () => triggerExtensionRefresh(),
        },
      });
    } catch {
      setState({ status: "unreachable", serverOrigin });
    }
  }, []);

  useEffect(() => {
    void loadSession();
    return onExtensionRefresh(() => {
      void loadSession();
    });
  }, [loadSession]);

  if (state.status === "loading") {
    return (
      <main className="grid min-h-dvh place-items-center px-4 py-10 text-sm text-muted-foreground">
        正在連接函箋伺服器…
      </main>
    );
  }

  if (state.status === "unreachable") {
    return (
      <main className="mx-auto grid min-h-dvh max-w-md content-center gap-5 px-4 py-8">
        <header className="flex items-start gap-3">
          <div
            aria-hidden
            className="grid size-10 shrink-0 place-items-center rounded-md bg-primary font-serif text-lg text-primary-foreground"
          >
            函
          </div>
          <div>
            <h1 className="font-serif text-2xl leading-none">函箋</h1>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">
              連不上函箋伺服器（{state.serverOrigin}）。請先啟動本地服務（npm run dev:infisical）或改填已部署的 https 網址。
            </p>
          </div>
        </header>
        <ServerOriginForm
          initialOrigin={state.serverOrigin}
          onSaved={() => {
            void loadSession();
          }}
        />
      </main>
    );
  }

  if (state.status === "unconfigured") {
    return (
      <div>
        <SetupScreen providers={state.providers} issues={state.issues} />
        <div className="mx-auto max-w-2xl px-4 pb-10">
          <ServerOriginForm initialOrigin={state.serverOrigin} onSaved={() => void loadSession()} />
        </div>
      </div>
    );
  }

  if (state.status === "signed_out") {
    return (
      <div>
        <AuthScreen />
        <div className="mx-auto max-w-md px-4 pb-10">
          <ServerOriginForm initialOrigin={state.serverOrigin} onSaved={() => void loadSession()} />
        </div>
      </div>
    );
  }

  return <>{children(state.session)}</>;
}

export function ServerOriginForm({
  initialOrigin,
  onSaved,
}: {
  initialOrigin: string;
  onSaved?: (origin: string) => void;
}) {
  const [origin, setOrigin] = useState(initialOrigin);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    setOrigin(initialOrigin);
  }, [initialOrigin]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setNotice("");
    const saved = await writeServerOrigin(origin);
    if (!saved) {
      setError("請輸入 https 網址，或本地 http://127.0.0.1:4747。");
      return;
    }
    if (saved !== initialOrigin) {
      await clearAuthTokens();
    }
    setOrigin(saved);
    setNotice(`已切換至 ${saved}`);
    onSaved?.(saved);
  }

  return (
    <form className="grid gap-3 rounded-xl bg-card p-4 ring-1 ring-foreground/10" onSubmit={(event) => void submit(event)}>
      <div className="grid gap-1.5">
        <Label htmlFor="extension-server-origin">函箋伺服器網址</Label>
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
          <Input
            id="extension-server-origin"
            value={origin}
            inputMode="url"
            placeholder={DEFAULT_SERVER_ORIGIN}
            onChange={(event) => setOrigin(event.target.value)}
          />
          <Button type="submit" variant="outline">
            儲存網址
          </Button>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">
          API 金鑰與 Supabase 資料留在伺服器。本地開發預設為 {DEFAULT_SERVER_ORIGIN}，部署後可改填 Railway 的 https 網址。
        </p>
      </div>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      {notice ? <p className="text-xs text-muted-foreground">{notice}</p> : null}
    </form>
  );
}
