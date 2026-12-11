import { Activity, BadgeCheck, BarChart3, Bot, CircleHelp, CreditCard, Flag, Gauge, Globe, LayoutDashboard, Megaphone,
  Package, Settings, Shapes, Ticket, Users, Wallet } from "lucide-react";

export const adminSections = {
  dashboard: { label: "Overview", icon: LayoutDashboard },
  users: { label: "User Management", icon: Users },
  tokens: { label: "Token Management", icon: Wallet },
  recharge: { label: "Recharge Packages", icon: Package },
  payments: { label: "Payment Management", icon: CreditCard },
  analyses: { label: "Analysis Management", icon: Activity },
  categories: { label: "Comment Categories", icon: Shapes },
  "ai-settings": { label: "AI Configuration", icon: Bot },
  "guest-settings": { label: "Guest Access", icon: Gauge },
  features: { label: "Feature Management", icon: Flag },
  website: { label: "Website Management", icon: Globe },
  announcements: { label: "Announcements", icon: Megaphone },
  support: { label: "Support Management", icon: Ticket },
  reports: { label: "Reports and Analytics", icon: BarChart3 },
  "audit-logs": { label: "Security and Audit Logs", icon: BadgeCheck },
  settings: { label: "Platform Settings", icon: Settings },
};
export type AdminSection = keyof typeof adminSections;
export const supportIcon = CircleHelp;

