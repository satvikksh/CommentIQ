import { billingFailure, billingJson } from "@/lib/billing-http";
import { checkoutReady, pricing } from "@/lib/cashfree";

import { getPlatform } from "@/services/platform";

export async function GET() {
  try {
    const settings = await getPlatform();
    return billingJson({ success: true, data: { ...pricing(settings), checkoutReady: checkoutReady() && settings.features.recharge && !settings.features.maintenance } });
  } catch (error) {
    return billingFailure(error);
  }
}
