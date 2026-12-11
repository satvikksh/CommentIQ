export class BillingProblem extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly orderId?: string) {
    super(message);
  }
}
