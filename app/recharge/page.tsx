import Link from "next/link";
import { requireUser } from "@/lib/auth/server";
import { checkoutReady, pricing } from "@/lib/cashfree";
import Announcements from "@/components/layout/Announcements";
import Workbench from "@/components/layout/Workbench";
import { RechargeShop } from "@/components/billing/Checkout";
import { WalletOverview } from "@/components/billing/Wallet";
import { PaymentList } from "@/components/billing/BillingHistory";
import { listPayments, paymentQuery } from "@/services/billing-history";
import { getWallet, publicWallet } from "@/services/token-wallet";

import { activeAnnouncements, getPlatform } from "@/services/platform";

export const metadata = { title: "Recharge tokens" };

export default async function RechargePage() {
  const user = await requireUser();
  const [wallet, recent, settings] = await Promise.all([getWallet(user.id), listPayments(paymentQuery.parse({ limit: 5 }), user.id), getPlatform()]);
  const announcements = await activeAnnouncements("recharge", user.id, wallet.availableBalance);
  return <Workbench><div className="stack">
    <h1>Recharge tokens</h1>
    <Announcements rows={announcements} />
    <WalletOverview initial={publicWallet(wallet)} actions={false} />
    <RechargeShop {...pricing(settings)} analysisCost={settings.tokens.cost} enabled={checkoutReady() && settings.features.recharge && !settings.features.maintenance && !user.rechargeRestricted} />
    <section className="panel stack">
      <div className="flex flex-wrap justify-between gap-2 items-center"><h2>Recent payments</h2><Link className="text-link" href="/recharge/history">View history</Link></div>
      <PaymentList rows={recent.rows} />
    </section>
    <section className="panel stack">
      <h2>Recharge questions</h2>
      <details><summary>When do tokens appear?</summary><p className="muted mt-2">Your wallet is credited once Cashfree confirms the payment. Open the order from recent payments to check its status.</p></details>
      <details><summary>Do purchased tokens expire?</summary><p className="muted mt-2">Purchased tokens stay available until used. A failed or cancelled analysis releases its reservation.</p></details>
      <details><summary>How are refunds handled?</summary><p className="muted mt-2">Contact the merchant with your order ID to review a refund. After Cashfree confirms it, unused tokens from that recharge are reversed. Used tokens are recorded for review without making your wallet balance negative.</p></details>
    </section>
  </div></Workbench>;
}
