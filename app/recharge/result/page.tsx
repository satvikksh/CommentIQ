import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth/server";
import { checkoutMode, checkoutReady, orderIdSchema } from "@/lib/cashfree";
import { prisma } from "@/lib/prisma";
import Workbench from "@/components/layout/Workbench";
import PaymentResult from "@/components/billing/PaymentResult";
import { paymentFields } from "@/services/cashfree-payments";
import { getWallet } from "@/services/token-wallet";

export const metadata = { title: "Payment details" };

export default async function PaymentPage({ searchParams }: { searchParams: Promise<{ order_id?: string }> }) {
  const user = await requireUser();
  const query = await searchParams;
  const id = orderIdSchema.safeParse(query.order_id);
  if (!id.success) notFound();
  const payment = await prisma.paymentTransaction.findFirst({ where: { orderId: id.data, userId: user.id }, select: paymentFields });
  if (!payment) notFound();
  const wallet = await getWallet(user.id);
  return <Workbench><div className="narrow stack">
    <Link className="text-link w-fit" href="/recharge">Back to wallet</Link>
    <PaymentResult key={payment.orderId} initial={payment} initialBalance={wallet.availableBalance}
      checkoutEnabled={checkoutReady() && checkoutMode() === payment.environment} />
  </div></Workbench>;
}
