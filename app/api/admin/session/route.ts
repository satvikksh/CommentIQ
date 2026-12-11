import { adminRoute } from "@/lib/admin/http";
export const GET = adminRoute(async ({ actor }) => ({ email: actor }));

