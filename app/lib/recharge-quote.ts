export type RechargeQuote = {
  baseQuantity: number;
  bonus: number;
  amountInPaise: number;
  pricePerTokenPaise: number;
  discountPercent: number;
  packageId?: string;
  packageName?: string;
  paymentMethods: string;
};

export function quoteAmount(quantity: number, price: number, discount: number, override = 0) {
  return Math.round((override || quantity * price) * (100 - discount) / 100);
}

