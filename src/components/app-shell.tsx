"use client";

import { cn } from "@/lib/utils";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";

export function AppShell({
  email,
  note = "",
  sidebar,
  children,
}: {
  email: string;
  note?: string;
  sidebar?: ReactNode;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [mobileListOpen, setMobileListOpen] = useState(false);

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.refresh();
  }

  return (
    <div className="flex h-dvh flex-col overflow-hidden md:flex-row">
      <aside className="flex w-full shrink-0 flex-col overflow-hidden border-b border-border/80 md:h-full md:w-64 md:border-r md:border-b-0">
        <div className="flex items-center justify-between gap-3 px-4 py-3 md:py-4">
          <div className="flex items-center gap-3">
            <div
              aria-hidden
              className="grid size-9 shrink-0 place-items-center rounded-md bg-primary font-serif text-base text-primary-foreground md:size-10 md:text-lg"
            >
              函
            </div>
            <p className="font-serif text-xl leading-none tracking-tight md:text-2xl">函箋</p>
          </div>
          <div className="flex items-center gap-3 text-xs md:hidden">
            {sidebar ? (
              <button
                type="button"
                aria-expanded={mobileListOpen}
                className="rounded-md border border-border px-2.5 py-1 text-foreground hover:bg-muted"
                onClick={() => setMobileListOpen((open) => !open)}
              >
                {mobileListOpen ? "收起信件" : "已存信件"}
              </button>
            ) : null}
            <button
              type="button"
              className="text-muted-foreground underline-offset-4 hover:underline"
              onClick={() => void logout()}
            >
              登出
            </button>
          </div>
        </div>
        <nav aria-label="主要" className="flex flex-wrap gap-1 px-3 pb-2 md:grid md:pb-0">
          <ShellLink href="/jobs" current={pathname === "/jobs"}>
            職缺連結
          </ShellLink>
          <ShellLink href="/" current={pathname === "/"}>
            寫作新信件
          </ShellLink>
          <ShellLink href="/stats" current={pathname === "/stats"}>
            統計
          </ShellLink>
          <ShellLink href="/settings" current={pathname === "/settings"}>
            設定
          </ShellLink>
        </nav>
        {note ? <p className="px-4 pb-2 text-xs text-destructive md:hidden">{note}</p> : null}
        {sidebar ? (
          <div
            className={cn(
              "min-h-0 flex-1 overflow-y-auto px-3",
              mobileListOpen ? "mt-2 max-h-[36vh] border-t border-border/60 pt-2 md:mt-4 md:max-h-none md:border-t-0 md:pt-0" : "hidden md:mt-4 md:block",
            )}
          >
            {sidebar}
          </div>
        ) : null}
        <div className="mt-auto hidden shrink-0 border-t border-border/80 px-4 py-3 text-sm md:block">
          <p className="truncate font-medium">{email}</p>
          {note ? <p className="mt-1 text-xs text-destructive">{note}</p> : null}
          <button type="button" className="mt-1 text-muted-foreground underline-offset-4 hover:underline" onClick={() => void logout()}>
            登出
          </button>
        </div>
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{children}</div>
    </div>
  );
}

function ShellLink({ href, current, children }: { href: string; current: boolean; children: string }) {
  return (
    <Link
      href={href}
      aria-current={current ? "page" : undefined}
      className={cn(
        "rounded-lg px-3 py-2 text-sm hover:bg-muted",
        current ? "bg-muted font-medium" : "text-muted-foreground",
      )}
    >
      {children}
    </Link>
  );
}
