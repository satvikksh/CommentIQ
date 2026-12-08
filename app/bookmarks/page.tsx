import type { Metadata } from "next";
import { Prisma } from "@prisma/client";
import Link from "next/link";
import { categories } from "@/lib/analysis-contract";
import { requireUser } from "@/lib/auth/server";
import { labelCategory } from "@/lib/category-label";
import { prisma } from "@/lib/prisma";
import { filterComments, publicCommentFields, publishedReport } from "@/services/report.service";
import Workbench from "@/components/layout/Workbench";
import BookmarkedComment from "@/components/analysis/BookmarkedComment";

export const metadata: Metadata = { title: "Bookmarks" };
const limit = 15;

export default async function Bookmarks({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  const search = typeof params.search === "string" ? params.search.trim().slice(0, 200) : "";
  const category = typeof params.category === "string" ? params.category.trim().slice(0, 100) : "";
  const page = typeof params.page === "string" && /^\d{1,4}$/.test(params.page) ? Math.max(1, Number(params.page)) : 1;
  const { where: filter } = filterComments("", { search, category, sentiment: "", sort: "newest" });
  const where: Prisma.CommentBookmarkWhereInput = {
    userId: user.id, analysis: { userId: user.id, ...publishedReport },
    comment: { AND: filter.AND.slice(1) },
  };
  const [rows, total] = await Promise.all([
    prisma.commentBookmark.findMany({
      where, take: limit, skip: (page - 1) * limit, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: { comment: { select: publicCommentFields }, analysis: { select: { title: true, video: { select: { youtubeId: true } } } } },
    }),
    prisma.commentBookmark.count({ where }),
  ]);
  const href = (next: number) => "/bookmarks?" + new URLSearchParams({ search, category, page: String(next) });
  return <Workbench><div className="stack">
    <div className="flex justify-between flex-wrap gap-2 items-center"><h1>Bookmarked comments</h1><Link className="button" href="/history?bookmarked=true">Bookmarked analyses</Link></div>
    <section className="panel stack">
      <form className="flex flex-wrap items-end gap-2" action="/bookmarks">
        <label className="field">Search bookmarks<input type="search" name="search" defaultValue={search} maxLength={200} placeholder="Comment text or author" /></label>
        <label className="field">Category<select name="category" defaultValue={category}><option value="">All categories</option>
          {[...categories, "unclassified"].map((value) => <option key={value} value={value}>{labelCategory(value)}</option>)}
        </select></label>
        <button className="button" type="submit">Apply filters</button><Link className="button subtle" href="/bookmarks">Reset</Link>
      </form>
      <p className="meta-line">{total.toLocaleString()} matching bookmarks</p>
      {rows.length ? rows.map(({ id, analysis, analysisId, comment }) => <BookmarkedComment key={id} analysisId={analysisId} title={analysis.title}
        videoId={analysis.video.youtubeId} comment={{
          ...comment, publishedAt: comment.publishedAt?.toISOString() ?? null, sourceUpdatedAt: comment.sourceUpdatedAt?.toISOString() ?? null, bookmarked: true,
        }} />) : <p className="notice">{search || category ? "No bookmarks match your filters." : "Bookmark comments from an analysis to see them here."}</p>}
      {(page > 1 || page * limit < total) && <nav className="flex flex-wrap gap-2" aria-label="Bookmark pagination">
        {page > 1 && <Link className="button" href={href(page - 1)}>Previous</Link>}
        {page * limit < total && <Link className="button" href={href(page + 1)}>Next</Link>}
      </nav>}
    </section>
  </div></Workbench>;
}
