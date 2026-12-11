import "../admin/admin.css";
import { redirect } from "next/navigation";
import AdminLogin from "@/components/admin/AdminLogin";
import { getInitialTheme } from "@/lib/server-theme";
import { readAdminSession } from "@/lib/admin/session";

export const metadata = { title: "Admin Portal", robots: { index: false, follow: false } };

export default async function AdminLoginPage() {
  if (await readAdminSession()) redirect("/admin/dashboard");
  return <AdminLogin theme={await getInitialTheme()} />;
}

