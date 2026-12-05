import {
  useEffect,
  useState,
  type AnchorHTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from "react";
import { triggerExtensionRefresh } from "@/extension/api-bridge";

const VALID_PATHS = new Set(["/", "/jobs", "/stats", "/settings"]);

export function currentHashPath(): string {
  if (typeof window === "undefined") return "/";
  const raw = window.location.hash.replace(/^#/, "") || "/";
  const normalized = raw.startsWith("/") ? raw : `/${raw}`;
  return VALID_PATHS.has(normalized) ? normalized : "/";
}

export function navigateHash(href: string): void {
  if (typeof window === "undefined") return;
  const target = VALID_PATHS.has(href) ? href : "/";
  const nextHash = `#${target}`;
  if (window.location.hash !== nextHash) {
    window.location.hash = nextHash;
  } else {
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  }
}

export function usePathname(): string {
  const [pathname, setPathname] = useState(currentHashPath);
  useEffect(() => {
    const sync = () => setPathname(currentHashPath());
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  return pathname;
}

export function useRouter() {
  return {
    push(href: string) {
      navigateHash(href);
    },
    replace(href: string) {
      navigateHash(href);
    },
    refresh() {
      triggerExtensionRefresh();
    },
  };
}

export default function Link({
  href,
  onClick,
  children,
  ...props
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
  href: string;
  children: ReactNode;
}) {
  return (
    <a
      {...props}
      href={`#${href}`}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        event.preventDefault();
        navigateHash(href);
      }}
    >
      {children}
    </a>
  );
}
