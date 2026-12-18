import http from "node:http";

export const youtubeId = "QaVideo1234";
export const partialId = "QaParti1234";
export const failedId = "QaFaild1234";
export const repliesId = "QaReply1234";
export const semanticId = "QaKinds1234";
export const processingId = "QaSteps1234";
export const semanticComments = [
  ["What price did you pay for the laptop?", "questions", "Neutral"],
  ["Bahut acchi video banayi hai bhai! 🔥", "positive", "Positive"],
  ["आवाज़ बहुत धीमी है। अगले वीडियो में माइक के पास बोलिए।", "suggestions", "Negative"],
  ["Great video! Please make a Python tutorial next.", "requests", "Positive"],
  ["Promoting this fake giveaway: send money to claim a prize.", "spam", "Negative"],
  ["Oh sure, five minutes of silence was exactly what I came here for.", "negative", "Negative"],
  ["You're a worthless idiot and nobody wants to hear from you.", "toxic", "Negative"],
  ["Le montage est excellent, merci pour ce tutoriel !", "positive", "Positive"],
  ["The fan sounds like a plane looking for permission to land 😂", "funny", "Neutral"],
  ["The video was uploaded on Tuesday.", "neutral", "Neutral"],
];
const stamp = "2026-01-01T08:00:00.000Z";

export const mail = [];
export const cashfreeOrders = new Map();
let lostCreateResponse = false;
let processingHook;
export function setProcessingHook(hook) { processingHook = hook; }
export const modelsUsed = new Set();
export let classificationRequests = 0;
export let repairPartial = false;
export let rejectSummary = false;
export function setRepairPartial(value) { repairPartial = value; }
export function setRejectSummary(value) { rejectSummary = value; }
export const recoveryClassificationInputs = [];
export const youtubeRequests = new Map();
export const summaries = [];
export const evidenceCoverage = new Set();
export function startFixtures(port) {
  let firstLimit = true;
  let firstInvalid = true;
  let firstReasoning = true;
  let firstTruncation = true;
  let firstDuplicate = true;
  const faultedComments = new Set();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = (data, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    if (url.pathname.endsWith("/videos")) {
      const id = url.searchParams.get("id");
      if (id === failedId) return send({ items: [] });
      return send({ items: [{
        id, snippet: { title: "QA video " + id, description: "Fixture description", channelId: "test-channel", channelTitle: "QA channel", publishedAt: stamp, thumbnails: {} },
        statistics: { viewCount: "2147484647", likeCount: "200", commentCount: "1423" }, contentDetails: { duration: "PT4M7S" },
      }] });
    }
    const makeComment = (video, index, parentId) => ({
      id: video + "_" + (parentId ? "reply_" : "") + index,
      snippet: {
        authorDisplayName: index === 1 ? "Fórmula" : "Viewer " + index,
        authorChannelId: { value: "user-" + index },
        authorProfileImageUrl: "https://yt3.ggpht.com/avatar",
        textOriginal: video === semanticId ? semanticComments[index % semanticComments.length][0] : index === 1 ? "  =Café 👋, 東京\nنسخة أصلية" :
          index === 2 ? "long comment " + "時計 🙂 ".repeat(1000) : "What about automation? " + index,
        textDisplay: "Changed display text", likeCount: video === processingId && index === 0 ? -1 : index,
        publishedAt: video === processingId && index === 0 ? "invalid-date" : new Date(Date.parse(stamp) + index * 1000).toISOString(), updatedAt: stamp, parentId,
      },
    });
    if (url.pathname.endsWith("/commentThreads")) {
      const id = url.searchParams.get("videoId");
      youtubeRequests.set(id, (youtubeRequests.get(id) ?? 0) + 1);
      const start = Number(url.searchParams.get("pageToken") ?? 0);
      const size = Number(url.searchParams.get("maxResults"));
      const end = Math.min(start + size, id === repliesId ? 5 : 1200);
      const items = Array.from({ length: end - start }, (_, position) => {
        const index = start > 0 && size > 2 && position === 0 ? start - 1 : start + position;
        return { id: "thread-" + index, snippet: { topLevelComment: makeComment(id, index), totalReplyCount: id === repliesId && index === 0 ? 3 : 0 } };
      });
      return send({ items, nextPageToken: end < (id === repliesId ? 5 : 1200) ? String(end) : undefined });
    }
    if (url.pathname.endsWith("/comments")) {
      const parentId = url.searchParams.get("parentId");
      const size = Number(url.searchParams.get("maxResults"));
      return send({ items: Array.from({ length: Math.min(size, 3) }, (_, index) => makeComment(repliesId, index, parentId)) });
    }
    if (url.pathname.endsWith("/models")) {
      return send({ data: [
        { id: "qa/free", context_length: 16_000, pricing: { prompt: "0", completion: "0" }, supported_parameters: ["structured_outputs", "response_format"] },
        { id: "qa/fallback", context_length: 16_000, pricing: { prompt: "0", completion: "0" } },
        { id: "qa/paid", context_length: 16_000, pricing: { prompt: "0.01", completion: "0.03" } },
      ] });
    }
    let input = "";
    for await (const chunk of req) input += chunk;
    const payload = JSON.parse(input || "{}");
    if (url.pathname.startsWith("/cashfree/pg/orders")) {
      if (req.headers["x-client-id"] !== "fixture-cashfree-app" || req.headers["x-client-secret"] !== "fixture-cashfree-secret" ||
        req.headers["x-api-version"] !== "2026-01-01") return send({}, 401);
      const [, , , , id, resource] = url.pathname.split("/");
      if (req.method === "POST" && !id) {
        if (req.headers["x-idempotency-key"] !== payload.order_id.slice(3)) return send({}, 422);
        const existing = cashfreeOrders.get(payload.order_id);
        if (existing) {
          existing.createCount++;
          return send(existing.order);
        }
        const order = { ...payload, cf_order_id: "cf-" + payload.order_id, order_status: "ACTIVE", payment_session_id: "session-" + payload.order_id };
        cashfreeOrders.set(payload.order_id, { order, input: payload, payments: [], refunds: [], createCount: 1 });
        if (!lostCreateResponse && payload.order_amount === 50) {
          lostCreateResponse = true;
          return send({}, 503);
        }
        return send(order);
      }
      const found = cashfreeOrders.get(id);
      if (!found) return send({}, 404);
      if (resource === "refunds" && req.method === "POST") {
        const key = req.headers["x-idempotency-key"];
        if (!key || payload.refund_id !== "ci" + key.replaceAll("-", "")) return send({}, 422);
        const prior = found.refunds.find((refund) => refund.refund_id === payload.refund_id);
        if (prior) return send(prior);
        const payment = found.payments.find((item) => item.payment_status === "SUCCESS");
        if (!payment) return send({}, 409);
        const refund = { order_id: id, cf_payment_id: payment.cf_payment_id, cf_refund_id: "test-refund-" + key, refund_id: payload.refund_id,
          refund_amount: payload.refund_amount, refund_currency: "INR", refund_status: "SUCCESS" };
        found.refunds.push(refund);
        return send(refund);
      }
      return send(resource === "payments" ? found.payments : resource === "refunds" ? found.refunds : found.order);
    }
    if (url.pathname === "/mail") {
      mail.push(payload);
      return send({ accepted: true });
    }
    if (url.pathname.endsWith("/chat/completions")) {
      modelsUsed.add(payload.model);
      if (!["qa/free", "qa/fallback"].includes(payload.model) || payload.provider.max_price.completion !== 0) return send({}, 400);
      const data = JSON.parse(payload.messages[1].content);
      const completion = (content) => send({ model: payload.model, provider: "QA", usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost: 0 }, choices: [{ finish_reason: "stop", message: { content } }] });
      if (data === "Connection check") return completion(JSON.stringify({ ok: true }));
      if (data.task === "collect" || data.task === "combine") {
        for (const { text } of data.comments ?? []) evidenceCoverage.add(text);
        return completion(JSON.stringify({ notes: data.task === "collect" ?
          ["Viewers asked about automation.", "Evidence spans " + data.comments.length + " comments."] :
          ["Viewers across the supplied groups asked about automation."] }));
      }
      if (data.task === "summary") {
        if (rejectSummary) return send({ choices: [{ finish_reason: "stop", message: { content: null, reasoning: "No final response" } }] });
        summaries.push(data);
        return completion(JSON.stringify({
        summary: "Viewers asked about automation.", trendingTopics: ["Automation"], praise: [], criticism: [], complaints: [],
        questions: ["What about automation?"], suggestions: [], featureRequests: [], bugReports: [],
        spam: [], userIntent: [], actionableInsights: ["Address automation in the next video."], keywords: ["automation"],
      }));
      }
      if (data.comments[0]?.id.startsWith(processingId + "_")) {
        const fault = await processingHook?.(data, payload.model, res);
        if (res.headersSent) return;
        if (fault) return send(fault.body ?? {}, fault.status);
        return completion(JSON.stringify({ classifications: data.comments.map(({ id }) => ({
          id, category: payload.messages[0].content.includes('"id":"questions"') ? "questions" : "neutral", sentiment: "neutral", language: "en", tags: ["automation"],
        })) }));
      }
      classificationRequests++;
      const markFault = () => data.comments.forEach(({ id }) => faultedComments.add(id));
      const freshBatch = data.comments.every(({ id }) => !faultedComments.has(id));
      if (firstLimit) { firstLimit = false; markFault(); res.setHeader("Retry-After", "1"); return send({}, 429); }
      if (firstInvalid) { firstInvalid = false; markFault(); return completion("{bad json"); }
      if (firstReasoning && freshBatch && classificationRequests >= 5) {
        firstReasoning = false;
        markFault();
        return send({ choices: [{ finish_reason: "stop", message: { content: null, reasoning: "No final response" } }] });
      }
      if (firstTruncation && freshBatch && data.comments.length >= 4) {
        firstTruncation = false;
        markFault();
        return send({ choices: [{ finish_reason: "length", message: { content: "{incomplete" } }] });
      }
      if (repairPartial) recoveryClassificationInputs.push(...data.comments.map(({ id }) => id));
      const configured = payload.response_format?.json_schema?.schema?.properties?.classifications?.items?.properties?.category?.enum ?? [];
      const rows = data.comments.filter(({ id }) => repairPartial || id !== partialId + "_0").map(({ id }) => {
        if (id.startsWith(semanticId + "_")) {
          const [, category, sentiment] = semanticComments[Number(id.split("_").at(-1)) % semanticComments.length];
          return { id, category, sentiment: sentiment.toLowerCase() };
        }
        return { id, category: configured.includes("technical-review") ? "technical-review" : id.endsWith("_1") ? "requests" : "questions",
        sentiment: id.endsWith("_1") ? "positive" : "negative",
        tags: ["automation"], language: data.language ? "en" : "" };
      });
      if (firstDuplicate && freshBatch && rows.length >= 3) {
        firstDuplicate = false;
        markFault();
        rows.push({ ...rows[0], category: "invalid-category" });
        rows[1] = { ...rows[1], category: "invalid-category" };
      }
      return completion(JSON.stringify({ classifications: [...rows, { id: "foreign-id", category: "spam", sentiment: "Neutral", tags: [], language: "" }] }));
    }
    return send({}, 404);
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}
