import { headers } from "next/headers";
import { Wrench } from "lucide-react";
import BrandLogo from "@/components/layout/BrandLogo";
import { getPlatform } from "@/services/platform";

export default async function PlatformTemplate({ children }: { children: React.ReactNode }) {
  const path = (await headers()).get("x-commentiq-path")?.split("?")[0] ?? "/";
  if (path === "/adminlogin" || path === "/admin" || path.startsWith("/admin/") || path === "/recharge/result") return children;
  const settings = await getPlatform();
  if (!settings.features.maintenance) return children;
  return <main id="main" className="site-width section-inner"><section className="narrow panel stack">
    <BrandLogo name={settings.website.name} /><Wrench size={24} aria-hidden />
    <h1>Scheduled maintenance</h1><p>{settings.maintenance.message}</p>
    {settings.maintenance.restoration && <p className="meta-line">{settings.maintenance.restoration}</p>}
  </section></main>;
}

