"use client";

import AdminCharts from "./AdminCharts";
import AdminSettings from "./AdminSettings";
import AdminAnnouncements from "./AdminAnnouncements";
import TokenManagement from "./TokenManagement";
import { BulkCredit, PaymentDetail, RecordList, SupportDetail, UserDetail, WalletAdjustment } from "./AdminRecords";
import { adminSections, type AdminSection } from "./navigation";

export default function AdminSectionView({ section, detail }: { section: AdminSection; detail?: string }) {
  const { label } = adminSections[section];
  return <div className="stack">
    <h1>{label}</h1>
    {(section === "dashboard" || section === "reports") && <AdminCharts />}
    {section === "users" && (detail ? <UserDetail id={detail} /> : <RecordList section="users" />)}
    {section === "payments" && (detail ? <PaymentDetail id={detail} /> : <RecordList section="payments" />)}
    {section === "support" && (detail ? <SupportDetail id={detail} /> : <RecordList section="support" />)}
    {section === "audit-logs" && <RecordList section="audit-logs" />}
    {section === "announcements" && <AdminAnnouncements />}
    {section === "tokens" && <><TokenManagement /><div className="admin-edit-grid"><WalletAdjustment /><BulkCredit /></div><RecordList section="users" /></>}
    <AdminSettings section={section} />
  </div>;
}

