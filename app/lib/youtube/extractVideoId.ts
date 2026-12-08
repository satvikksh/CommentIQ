const idPattern = /^[A-Za-z0-9_-]{11}$/;

export function extractVideoId(input: string): string | null {
  const value = input.trim();
  if (idPattern.test(value)) return value;
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) return null;
    const host = url.hostname.replace(/^www\./, "");
    const [section, pathId] = url.pathname.split("/").filter(Boolean);
    if (host === "youtu.be") return idPattern.test(section ?? "") ? section : null;
    if (!["youtube.com", "m.youtube.com", "music.youtube.com"].includes(host)) return null;
    const id = section === "watch" ? url.searchParams.get("v") : ["shorts", "live", "embed", "v"].includes(section) ? pathId : null;
    return id && idPattern.test(id) ? id : null;
  } catch {
    return null;
  }
}
