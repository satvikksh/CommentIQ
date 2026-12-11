import Link from "next/link";
import Brand from "./Brand";
import { getPlatform } from "@/services/platform";

export default async function Footer() {
  const { website, features } = await getPlatform();
  return <footer className="site-footer">
    <div className="site-width footer-content">
      <div className="stack gap-2"><Brand name={website.name} /><p className="muted text-sm">{website.footer || website.description}</p></div>
      <nav aria-label="Footer navigation">
        {features.analysis && <Link href="/analyze">Analyze</Link>}<Link href="/#features">Features</Link><Link href="/#faq">FAQ</Link><Link href="/terms">Terms & privacy</Link>{features.support && <Link href="/support">Support</Link>}
        {website.links.map(({ label, url }) => <a key={label + url} href={url}>{label}</a>)}
      </nav>
    </div>
  </footer>;
}
