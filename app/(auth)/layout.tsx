import BrandLogo from "@/components/layout/BrandLogo";
import ThemeControl from "@/components/layout/ThemeControl";
import { getInitialTheme } from "@/lib/server-theme";

export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const theme = await getInitialTheme();
  return <main id="main" className="auth-layout">
    <div className="auth-card"><header className="auth-bar"><BrandLogo /><ThemeControl initial={theme} /></header><section className="panel">{children}</section></div>
  </main>;
}
