"use client";

import { createContext, useContext, useEffect, useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { usePathname, useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, LogOut, Menu, Search, X } from "lucide-react";
import { ThemeToggle } from "./theme-toggle";
import { api, clearToken } from "@/lib/api";
import type { Role } from "@/lib/types";

const nav: Array<{ href: Route; label: string; roles?: Role[] }> = [
  { href: "/app/manuals", label: "Manuals" },
  { href: "/app/reviews", label: "Reviews", roles: ["manager", "admin"] },
  { href: "/app/assets", label: "Files", roles: ["manager", "admin"] },
  { href: "/app/admin", label: "Settings", roles: ["admin"] }
];

type CurrentUser = { id: string; name: string; role: Role };
const UserContext = createContext<CurrentUser | undefined>(undefined);
export const useCurrentUser = () => useContext(UserContext);

export function visibleNavItemsForRole(role?: Role | null) {
  return nav.filter(item => !item.roles || (role && item.roles.includes(role)));
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const { data: user, isError } = useQuery({
    queryKey: ["current-user"], queryFn: async () => (await api<{ data: CurrentUser }>("/auth/me")).data, retry: false
  });
  useEffect(() => setOpen(false), [pathname]);

  async function logout() {
    if (!window.dispatchEvent(new Event("manualflow:navigate", { cancelable: true }))) return;
    try {
      await api("/auth/logout", { method: "POST" });
    } finally {
      clearToken();
      client.clear();
      router.replace("/login");
      router.refresh();
    }
  }

  return (
    <UserContext.Provider value={user}>
      <div className="min-h-screen bg-panel">
        <header className="sticky top-0 z-30 border-b border-line bg-white print:hidden" onKeyDown={e => { if (e.key === "Escape") setOpen(false); }}>
          <div className="page-container flex h-16 items-center gap-4">
            <BookOpen className="text-emerald-700" aria-hidden />
            <nav className="hidden items-center gap-1 md:flex">
              {visibleNavItemsForRole(user?.role).map(item => (
                <Link key={item.href} href={item.href} aria-current={pathname.startsWith(item.href) ? "page" : undefined}
                  className="rounded-md px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50 aria-[current=page]:bg-slate-100 aria-[current=page]:text-slate-950">{item.label}</Link>
              ))}
            </nav>
            <Link href="/app/manuals" className="font-semibold md:hidden">Manuals</Link>
            <button type="button" onClick={() => window.dispatchEvent(new Event("manualflow:open-quick-search"))} className="ml-auto inline-flex items-center gap-2 rounded-md p-2 text-sm text-slate-600 hover:bg-slate-50" aria-label="Quick search">
              <Search size={18} /><span className="hidden lg:inline">Search ⌘K</span>
            </button>
            <div className="relative flex h-full min-w-0 items-center">
              <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-controls="workspace-menu" aria-label="Account and navigation" className="flex min-w-0 items-center gap-2 rounded-md border border-line p-2 text-sm font-semibold">
                <span className="hidden truncate md:inline">{user?.name || "Account"}</span>{open ? <X size={18} /> : <Menu size={18} />}
              </button>
              {open ? <div id="workspace-menu" className="absolute right-0 top-full grid w-64 max-w-[calc(100vw-2rem)] gap-2 rounded-lg border border-line bg-white p-4 text-sm shadow-lg">
                <nav className="grid md:hidden">{visibleNavItemsForRole(user?.role).map(item =>
                  <Link key={item.href} href={item.href} className="py-3 font-semibold" onClick={() => setOpen(false)}>{item.label}</Link>
                )}</nav>
                <Link href="/" className="py-2">Public library</Link>
                <ThemeToggle />
                <button type="button" className="flex items-center gap-2 py-2 text-rose-700" onClick={logout}><LogOut size={16} /> Sign out</button>
              </div> : null}
            </div>
          </div>
        </header>
        <main className="page-container py-6">
          {isError ? <Link href="/login">Sign in again to access your manuals.</Link> : user ? children : <p>Loading workspace…</p>}
        </main>
      </div>
    </UserContext.Provider>
  );
}
