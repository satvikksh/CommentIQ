import { analysisPrisma as prisma } from "@/lib/analysis-database";
import { getVideo } from "@/lib/youtube/getVideo";

export async function ensureVideoRecord(video: Awaited<ReturnType<typeof getVideo>>) {
  // Keep legacy Prisma Int columns readable. The analysis snapshot stores exact nullable counts.
  const legacyMetric = (value: number | null) => Math.min(value ?? 0, 2_147_483_647);
  const fields = {
    title: video.title,
    description: video.description,
    channelTitle: video.channelTitle,
    channelId: video.channelId,
    thumbnail: video.thumbnail,
    publishedAt: new Date(video.publishedAt),
    duration: video.duration,
    views: legacyMetric(video.views),
    likes: legacyMetric(video.likes),
    comments: legacyMetric(video.comments),
  };
  return prisma.video.upsert({ where: { youtubeId: video.id }, update: fields, create: { youtubeId: video.id, ...fields } });
}
