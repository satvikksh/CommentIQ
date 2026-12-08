import Link from "next/link";
import Brand from "./Brand";

export default function Footer() {
  return <footer className="site-footer">
    <div className="site-width footer-content">
      <div className="stack gap-2"><Brand /><p className="muted text-sm">Audience research for YouTube creators.</p></div>
      <nav aria-label="Footer navigation">
        <Link href="/analyze">Analyze</Link><Link href="/#features">Features</Link><Link href="/#faq">FAQ</Link><Link href="/terms">Terms & privacy</Link>
      </nav>
    </div>
  </footer>;
}
