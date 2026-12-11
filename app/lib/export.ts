import type { Comment, Prisma } from "@prisma/client";
import { workbook } from "./excel";
import { categoryLabels, type Category } from "./analysis-contract";

type Report = Prisma.AnalysisGetPayload<{ include: { video: true; categories: true; comments: true } }>;
type ExportReport = Pick<Report, "title" | "createdAt" | "video" | "videoSnapshot" | "summary" | "categories" | "comments" |
  "totalComments" | "classifiedCount" | "overallSentiment" | "status" | "aiMetadata">;

export function escapeCsv(value: unknown) {
  const raw = value instanceof Date ? value.toISOString() : String(value ?? "");
  const safe = /^[\s\p{Cf}\p{Cc}]*[=+@\-＝＋＠－]|^[\t\r\n]/u.test(raw) ? "'" + raw : raw;
  return '"' + safe.replace(/"/g, '""') + '"';
}

function category(comment: Comment) {
  return comment.category ? categoryLabels[comment.category as Category] ?? comment.category : "Unclassified";
}

function commentRows(analysis: ExportReport) {
  return [[
    "YouTube comment ID", "Author", "Text", "Category", "Sentiment", "Likes", "Replies", "Published at", "Updated at", "Tags", "Language", "Parent comment ID", "Classification status",
  ], ...analysis.comments.map((comment) => [
    comment.youtubeId, comment.author, comment.text, category(comment), comment.sentiment, comment.likeCount,
    comment.replyCount, comment.publishedAt, comment.sourceUpdatedAt, Array.isArray(comment.tags) ? comment.tags.join(", ") : "",
    comment.language, comment.parentId, comment.classificationStatus ?? (comment.category && comment.sentiment ? "completed" : "unclassified"),
  ])];
}

export const buildAnalysisExcel = (analysis: ExportReport) => workbook(commentRows(analysis));

export function buildAnalysisCsv(analysis: ExportReport) {
  return "\uFEFF" + commentRows(analysis).map((row) => row.map(escapeCsv).join(",")).join("\r\n");
}

export function buildAnalysisJson(analysis: ExportReport) {
  return JSON.stringify({
    ...analysis,
    video: analysis.videoSnapshot ?? analysis.video,
    exportedCommentCount: analysis.comments.length,
  }, null, 2);
}

export async function buildAnalysisPdf(analysis: ExportReport) {
  const { default: PDFDocument } = await import("pdfkit");
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 44, info: { Title: analysis.title ?? analysis.video.title } });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    if (process.env.REPORT_PDF_FONT) doc.font(process.env.REPORT_PDF_FONT);
    doc.fontSize(13).fillColor("#a02c21").text("CommentIQ / Analysis report");
    doc.moveDown(0.5).fontSize(24).fillColor("#181716").text(analysis.title ?? analysis.video.title);
    doc.fontSize(10).fillColor("#514a44").text(analysis.createdAt.toISOString().slice(0, 10));
    doc.text("Fetched: " + analysis.totalComments + "  |  Exported: " + analysis.comments.length + "  |  Status: " + analysis.status);
    doc.text("Audience sentiment: " + (analysis.overallSentiment ?? "Unavailable"));
    if (analysis.summary) doc.moveDown().fontSize(11).text(analysis.summary, { lineGap: 3 });
    if (analysis.categories.length) {
      doc.moveDown().fontSize(15).fillColor("#181716").text("Categories");
      for (const item of analysis.categories) {
        doc.fontSize(10).text((categoryLabels[item.name as Category] ?? item.name) + "  " + item.count);
      }
    }
    doc.moveDown().fontSize(15).text("Comments");
    for (const comment of analysis.comments) {
      const date = comment.publishedAt?.toISOString().slice(0, 10) ?? "Date unavailable";
      doc.moveDown(0.7).fontSize(10).fillColor("#a02c21").text((comment.author ?? "Unknown author") + "  |  " + date);
      doc.fontSize(9).fillColor("#514a44").text([category(comment), comment.sentiment ?? "Unclassified sentiment", comment.likeCount + " likes"].join("  |  "));
      doc.fontSize(10).fillColor("#181716").text(comment.text, { lineGap: 2, paragraphGap: 2 });
    }
    doc.end();
  });
}
