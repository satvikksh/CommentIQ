"use client";

import Link from "next/link";
import { ArrowUpRight, Menu } from "lucide-react";
import { authClient } from "@/lib/auth/client";
import BrandLogo from "./BrandLogo";
import { WalletBadge } from "@/components/billing/Wallet";
import ThemeControl, { type Theme } from "./ThemeControl";

export default function Navbar({ theme = "system", registration = true, name }: { theme?: Theme; registration?: boolean; name?: string }) {
  const { data } = authClient.useSession();
  return <header className="site-header">
    <div className="site-width site-nav">
      <BrandLogo name={name} />
      <nav aria-label="Main navigation" className="desktop-site-nav">
        <Link href="/#features">Features</Link>
        <Link href="/#how-it-works">How it works</Link>
        <Link href="/#faq">FAQ</Link>
      </nav>
      <div className="site-actions">
        {data?.user && <WalletBadge key={data.user.id} />}
        <ThemeControl initial={theme} />
        {data?.user ? <Link className="button primary nav-wide" href="/dashboard">Dashboard <ArrowUpRight size={15} /></Link> :
          <><Link className="text-link nav-wide" href="/login">Log in</Link>{registration && <Link className="button primary nav-wide" href="/register">Create account <ArrowUpRight size={15} /></Link>}</>}
        <details className="mobile-site-nav">
          <summary aria-label="Navigation menu" className="button icon"><Menu size={19} /></summary>
          <nav aria-label="Mobile navigation">
            <Link href="/#features">Features</Link><Link href="/#how-it-works">How it works</Link><Link href="/#faq">FAQ</Link>
            {data?.user ? <Link href="/dashboard">Dashboard</Link> : <><Link href="/login">Log in</Link>{registration && <Link href="/register">Create account</Link>}</>}
          </nav>
        </details>
      </div>
    </div>
  </header>;
}
