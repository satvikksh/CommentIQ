import { getPlatform } from "@/services/platform";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getComments } from "@/lib/youtube/getComments";
import { extractVideoId } from "@/lib/youtube/extractVideoId";
import { getSessionUser } from "@/lib/auth/session";
import { YouTubeRequestError } from "@/lib/youtube/errors";
import { rateAllowed, readJsonBody, sameOrigin } from "@/lib/request-policy";

const schema = z.object({ url: z.string().max(2048), maxResults: z.coerce.number().int().min(1).max(1000).optional() });

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ success: false, error: "Request origin is not allowed." }, { status: 403 });
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ success: false, error: "Sign in to continue." }, { status: 401 });
  const input = schema.safeParse(await readJsonBody(req));
  const id = input.success ? extractVideoId(input.data.url) : null;
  if (!input.success || !id) return NextResponse.json({ success: false, error: "Enter a valid YouTube video and comment limit." }, { status: 400 });
  const settings = await getPlatform();
  if (settings.features.maintenance || !settings.features.analysis || user.analysisRestricted) {
    return NextResponse.json({ success: false, error: "Comment collection is currently unavailable." }, { status: 403 });
  }
  const limit = input.data.maxResults ?? settings.analysis.default;
  if (limit < settings.analysis.min || limit > settings.analysis.max) {
    return NextResponse.json({ success: false, error: "The comment limit is outside the configured range." }, { status: 400 });
  }
  if (!await rateAllowed("comment-fetch", user.id, 15, 3600)) return NextResponse.json({
    success: false, error: "Too many comment requests. Try again later.",
  }, { status: 429 });
  try {
    return NextResponse.json({ success: true, data: await getComments(id, limit) });
  } catch (error) {
    if (error instanceof YouTubeRequestError) return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    return NextResponse.json({ success: false, error: "Unable to collect comments." }, { status: 503 });
  }
}
