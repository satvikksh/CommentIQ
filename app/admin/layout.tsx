import AdminShell from "@/components/admin/AdminShell";
import { requireAdmin } from "@/lib/admin/session";
import { getInitialTheme } from "@/lib/server-theme";
import "./admin.css";

export const metadata = { robots: { index: false, follow: false } };

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const [admin, theme] = await Promise.all([requireAdmin(), getInitialTheme()]);
  return <AdminShell email={admin.email} theme={theme}>{children}</AdminShell>;
}

