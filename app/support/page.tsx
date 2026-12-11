import Workbench from "@/components/layout/Workbench";
import SupportTickets from "@/components/support/SupportTickets";
import { requireUser } from "@/lib/auth/server";
import { getPlatform } from "@/services/platform";

export const metadata = { title: "Support" };

export default async function SupportPage() {
  await requireUser();
  const { features, website } = await getPlatform();
  return <Workbench><div className="narrow stack">
    <h1>Support</h1>
    {website.contact && <p className="muted whitespace-pre-wrap">{website.contact}</p>}
    {website.email && <a className="text-link w-fit" href={"mailto:" + website.email}>{website.email}</a>}
    {features.support ? <SupportTickets /> : <p className="notice">Support tickets are temporarily unavailable.</p>}
  </div></Workbench>;
}

