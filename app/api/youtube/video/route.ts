import { getPlatform } from "@/services/platform";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { extractVideoId } from "@/lib/youtube/extractVideoId";
import { getVideo } from "@/lib/youtube/getVideo";
import { YouTubeRequestError } from "@/lib/youtube/errors";
import { rateAllowed, readJsonBody, requestIp, sameOrigin } from "@/lib/request-policy";
import { getSessionUser } from "@/lib/auth/session";
import { readGuest } from "@/lib/anonymousUsage";

const schema = z.object({ url: z.string().max(2048).optional(), videoId: z.string().max(2048).optional() });

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ success: false, error: "Request origin is not allowed." }, { status: 403 });
  const parsed = schema.safeParse(await readJsonBody(req));
  const id = parsed.success ? extractVideoId(parsed.data.url ?? parsed.data.videoId ?? "") : null;
  if (!id) return NextResponse.json({ success: false, error: "Enter a supported YouTube URL or video ID." }, { status: 400 });
  try {
    const [settings, user] = await Promise.all([getPlatform(), getSessionUser(req)]);
    if (settings.features.maintenance || !settings.features.analysis || user?.analysisRestricted || (!user && !settings.features.guest)) {
      return NextResponse.json({ success: false, error: "Video preview is currently unavailable." }, { status: 403 });
    }
    const owner = user?.id ?? readGuest(req.cookies)?.id ?? requestIp(req) ?? "anonymous";
    if (!await rateAllowed("video-preview", owner, 30, 600)) return NextResponse.json({
      success: false, error: "Too many video previews. Try again shortly.",
    }, { status: 429 });
    return NextResponse.json({ success: true, data: await getVideo(id) });
  } catch (error) {
    if (error instanceof YouTubeRequestError) return NextResponse.json({ success: false, error: error.message, code: error.code }, { status: error.status });
    return NextResponse.json({ success: false, error: "Unable to preview this video." }, { status: 503 });
  }
}
