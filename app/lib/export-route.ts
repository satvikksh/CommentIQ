import { getPlatform } from "@/services/platform";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { reportOwner } from "./auth/report-owner";
import { buildAnalysisCsv, buildAnalysisExcel, buildAnalysisJson, buildAnalysisPdf } from "./export";
import { prisma } from "./prisma";
import { objectIdPattern, rateAllowed, readJsonBody, sameOrigin } from "./request-policy";
import { commentFilters, filterComments, getOwnedReport, reportAccess, reportFilters, visibleComment, visibleReport } from "@/services/report.service";

const schema = commentFilters.extend({ analysisId: z.string().regex(objectIdPattern) });
const formats = { csv: "text/csv; charset=utf-8", json: "application/json; charset=utf-8", pdf: "application/pdf", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };

export function analysisExport(format: keyof typeof formats) {
  return async function handleExport(req: NextRequest) {
    if (!sameOrigin(req)) return NextResponse.json({ success: false, error: "Request origin is not allowed." }, { status: 403 });
    const owner = await reportOwner(req);
    if (!owner.userId && !owner.guestId) return NextResponse.json({ success: false, error: "Open an authorized analysis to export it." }, { status: 401 });
    const input = schema.safeParse(req.method === "GET" ? Object.fromEntries(req.nextUrl.searchParams) : await readJsonBody(req));
    if (!input.success) return NextResponse.json({ success: false, error: "Invalid analysis export filters." }, { status: 400 });
    const { analysisId } = input.data;
    const settings = await getPlatform();
    const report = await getOwnedReport(analysisId, owner, settings);
    if (!report) return NextResponse.json({ success: false, error: "Analysis not found." }, { status: 404 });
    const access = reportAccess(settings, !report.userId);
    const permitted = reportFilters(input.data, access);
    if (!access.export || !settings.features[format === "xlsx" ? "excel" : format] || !permitted || settings.features.maintenance) {
      return NextResponse.json({ success: false, error: "This export is currently unavailable." }, { status: 403 });
    }
    if (!await rateAllowed("export", owner.userId ?? owner.guestId!, 25, 600)) return NextResponse.json({
      success: false, error: "Too many exports. Try again shortly.",
    }, { status: 429 });
    const comments = await prisma.comment.findMany(filterComments(analysisId, permitted));
    const data = { ...visibleReport(report, access), comments: comments.map((comment) => visibleComment(comment, access)) };
    let body: string | Uint8Array<ArrayBuffer>;
    try {
      body = format === "pdf" ? new Uint8Array(await buildAnalysisPdf(data)) :
        format === "csv" ? buildAnalysisCsv(data) : format === "xlsx" ? buildAnalysisExcel(data) : buildAnalysisJson(data);
    } catch {
      return NextResponse.json({ success: false, error: "This export could not be generated." }, { status: 503 });
    }
    return new NextResponse(body, { headers: {
      "Content-Type": formats[format], "Cache-Control": "private, no-store",
      "Content-Disposition": 'attachment; filename="commentiq-' + analysisId + '.' + format + '"',
    } });
  };
}
