import { analysisExport } from "@/lib/export-route";

export const runtime = "nodejs";
export const GET = analysisExport("xlsx");
export const POST = GET;

