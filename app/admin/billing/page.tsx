import { requireAdmin } from "@/lib/admin/session";
import { redirect } from "next/navigation";

export default async function BillingAdminPage() {
  await requireAdmin();
  redirect("/admin/payments");
}

