import Brand from "@/components/layout/Brand";
import ThemeControl from "@/components/layout/ThemeControl";
import { getInitialTheme } from "@/lib/server-theme";

export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const theme = await getInitialTheme();
  return <main id="main" className="auth-layout">
    <div className="auth-card"><header className="auth-bar"><Brand /><ThemeControl initial={theme} /></header><section className="panel">{children}</section></div>
  </main>;
}
