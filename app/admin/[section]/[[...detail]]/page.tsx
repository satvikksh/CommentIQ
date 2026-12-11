import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/admin/session";
import AdminSectionView from "@/components/admin/AdminSectionView";
import { adminSections, type AdminSection } from "@/components/admin/navigation";

export default async function AdminSectionPage({ params }: { params: Promise<{ section: string; detail?: string[] }> }) {
  await requireAdmin();
  const { section, detail } = await params;
  if (!Object.hasOwn(adminSections, section) || (detail && (detail.length !== 1 || !["users", "payments", "support"].includes(section)))) notFound();
  return <AdminSectionView key={[section, ...detail ?? []].join("/")} section={section as AdminSection} detail={detail?.[0]} />;
}

