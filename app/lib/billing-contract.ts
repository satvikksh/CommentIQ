export const PRICE_PER_TOKEN_PAISE = 25;
export const WELCOME_TOKENS = 100;

export const rechargePackages = [
  { name: "Starter", quantity: 200 },
  { name: "Standard", quantity: 500 },
  { name: "Professional", quantity: 1000 },
] as const;

export const paymentStatuses = ["PENDING", "SUCCESS", "FAILED", "CANCELLED", "EXPIRED", "REFUNDED"] as const;
export const transactionTypes = [
  "WELCOME_BONUS", "WELCOME_EXPIRATION", "RECHARGE", "ANALYSIS_RESERVATION", "ANALYSIS_DEDUCTION",
  "ANALYSIS_REFUND", "REFUND_REVERSAL", "ADMIN_ADJUSTMENT",
  "SUBSCRIPTION_ALLOCATION", "CREDIT_EXPIRATION", "LEGACY_CONVERSION", "PROMOTIONAL_CREDIT",
] as const;

export type WalletBalance = {
  availableBalance: number;
  reservedBalance: number;
  totalFreeTokens: number;
  totalPurchasedTokens: number;
  totalConsumedTokens: number;
  totalRechargeAmountInPaise: string;
  plan: string;
  monthlyAllocated: number;
  monthlyConsumed: number;
  nextRenewalAt: string | null;
  totalReleased: number;
  totalPromotional: number;
  migrationRequired: boolean;
};

const wholeRupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 0 });
const fractionalRupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2 });

export function formatRupees(paise: number | string) {
  const amount = Number(paise);
  return (amount % 100 ? fractionalRupees : wholeRupees).format(amount / 100);
}

export const walletChangedEvent = "commentiq:wallet-changed";
