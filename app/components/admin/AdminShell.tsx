"use client";

import { useState } from "react";
import { Menu, LogOut, ChevronRight, ExternalLink, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import BrandLogo from "@/components/layout/BrandLogo";
import ThemeControl, { type Theme } from "@/components/layout/ThemeControl";
import { adminSections, type AdminSection } from "./navigation";
import { adminFetch } from "./client";

export default function AdminShell({ children, email, theme }: { children: React.ReactNode; email: string; theme: Theme }) {
  const [menu, setMenu] = useState<"auto" | "open" | "closed">("auto");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const route = usePathname().split("/")[2] as AdminSection;
  const router = useRouter();
  async function logout() {
    setPending(true);
    try {
      await adminFetch("logout", "POST", {});
      router.replace("/adminlogin");
      router.refresh();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Sign-out failed.");
      setPending(false);
    }
  }
  return <div className="admin-shell" data-menu={menu}>
    <aside className="admin-sidebar" id="admin-nav">
      <div className="admin-brand"><BrandLogo /><span className="admin-portal"><ShieldCheck size={14} /> Admin portal</span></div>
      <nav aria-label="Administration">{Object.entries(adminSections).map(([id, { label, icon: Icon }]) =>
        <Link key={id} href={"/admin/" + id} aria-current={route === id ? "page" : undefined}
          onClick={() => { if (matchMedia("(max-width: 800px)").matches) setMenu("closed"); }}><Icon size={17} aria-hidden />{label}</Link>)}</nav>
      <div className="admin-identity"><small title={email}>{email}</small>
        <button type="button" className="button" onClick={() => void logout()} disabled={pending}><LogOut size={15} /> {pending ? "Signing out…" : "Log out"}</button>
        {error && <span role="alert" className="error-text">{error}</span>}</div>
    </aside>
    {menu === "open" && <button type="button" className="admin-backdrop" aria-label="Close navigation" onClick={() => setMenu("closed")} />}
    <div className="admin-body">
      <header className="admin-top">
        <button type="button" className="button icon-button" aria-label="Toggle administration navigation" aria-controls="admin-nav"
          aria-expanded={menu === "auto" ? undefined : menu === "open"} onClick={() => setMenu(menu === "open" || menu === "auto" && !matchMedia("(max-width: 800px)").matches ? "closed" : "open")}><Menu size={19} /></button>
        <nav aria-label="Breadcrumb" className="admin-crumb"><Link href="/admin/dashboard">Admin</Link><ChevronRight size={14} />
          <span>{adminSections[route]?.label ?? "Overview"}</span></nav>
        <Link href="/" className="admin-site-link">Website <ExternalLink size={14} /></Link>
        <ThemeControl initial={theme} />
      </header>
      <main id="main" className="admin-main">{children}</main>
    </div>
  </div>;
}

