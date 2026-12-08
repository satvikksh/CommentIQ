"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRef, useState } from "react";
import { Bell, Bookmark, ChartNoAxesCombined, FileText, History, LayoutDashboard, LogOut, Menu, Plus, Settings2, SlidersHorizontal, UserRound, X } from "lucide-react";
import { authClient } from "@/lib/auth/client";
import Brand from "./Brand";
import ThemeControl, { type Theme } from "./ThemeControl";

const links = [
  { name: "Overview", href: "/dashboard", icon: LayoutDashboard },
  { name: "Analyze video", href: "/analyze", icon: Plus },
  { name: "History", href: "/history", icon: History },
  { name: "AI insights", href: "/ai", icon: ChartNoAxesCombined },
  { name: "Bookmarks", href: "/bookmarks", icon: Bookmark },
  { name: "Reports", href: "/reports", icon: FileText },
  { name: "Activity", href: "/dashboard/notifications", icon: Bell },
  { name: "Profile", href: "/profile", icon: UserRound },
  { name: "Settings", href: "/settings", icon: Settings2 },
];

function loginCallback(path: string) {
  return path + window.location.search;
}

export default function Workspace({ children, user, theme }: {
  children: React.ReactNode; user?: { name: string; email: string; image?: string | null } | null; theme?: Theme;
}) {
  const current = usePathname();
  const [loggingOut, setLoggingOut] = useState(false);
  const [error, setError] = useState("");
  const [failedImage, setFailedImage] = useState(false);
  const menu = useRef<HTMLDialogElement>(null);

  async function logout() {
    setLoggingOut(true);
    try {
      const result = await authClient.$fetch("/sign-out", { method: "POST", body: {} });
      if (result.error) throw new Error();
      window.location.assign("/");
    } catch {
      setError("Could not sign out. Try again.");
      setLoggingOut(false);
    }
  }

  const navigation = <nav aria-label="Workspace navigation">
    {links.map(({ name, href, icon: Icon }) => <Link key={href} href={href} aria-current={current === href ? "page" : undefined} onClick={() => menu.current?.close()}>
      <Icon size={17} aria-hidden="true" /> {name}
    </Link>)}
  </nav>;

  return <div className={user ? "workspace has-sidebar" : "workspace"}>
    {user && <>
      <aside className="workspace-sidebar">
        <Brand />{navigation}
        <div className="sidebar-account">
          {user.image?.startsWith("https://") && !failedImage ?
            <Image className="comment-avatar" src={user.image} alt="" width={32} height={32} unoptimized referrerPolicy="no-referrer" onError={() => setFailedImage(true)} /> :
            <span className="initials" aria-hidden="true">{user.name.trim().charAt(0).toUpperCase()}</span>}
          <div className="min-w-0"><p className="truncate font-semibold">{user.name}</p><p className="truncate muted text-xs">{user.email}</p></div>
        </div>
      </aside>
      <dialog ref={menu} className="workspace-dialog" aria-label="Workspace menu">
        <div className="flex items-center justify-between mb-3"><Brand /><button type="button" className="button icon" aria-label="Close navigation" onClick={() => menu.current?.close()}><X size={17} /></button></div>
        {navigation}
      </dialog>
    </>}
    <div className="workspace-main">
      <header className="workspace-top">
        {user ? <><button type="button" className="button icon mobile-menu" aria-label="Open workspace navigation" aria-haspopup="dialog" onClick={() => menu.current?.showModal()}><Menu size={19} /></button>
          <span className="workspace-name"><SlidersHorizontal size={15} aria-hidden="true" /> Workspace</span></> : <Brand />}
        <div className="flex items-center gap-2">
          <ThemeControl initial={theme} />
          {user ? <button type="button" className="button icon" onClick={logout} disabled={loggingOut} aria-label="Sign out" title="Sign out"><LogOut size={17} /></button> :
            <Link className="button" href={"/login?callbackUrl=" + encodeURIComponent(current)} onClick={(event) => {
              if (window.location.search && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                event.preventDefault();
                window.location.assign("/login?callbackUrl=" + encodeURIComponent(loginCallback(current)));
              }
            }}>Log in</Link>}
        </div>
      </header>
      <main id="main" className="workspace-content">
        {error && <p className="notice danger" role="alert">{error}</p>}
        {children}
      </main>
    </div>
  </div>;
}
