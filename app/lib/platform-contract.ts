import { z } from "zod";
import { PRICE_PER_TOKEN_PAISE, WELCOME_TOKENS } from "./billing-contract";
import { categories, categoryLabels, DEFAULT_GUEST_ATTEMPTS } from "./analysis-contract";
import { defaultTokenRates } from "./token-contract";

const integer = (min: number, max: number) => z.number().int().min(min).max(max);
const text = (max: number) => z.string().trim().max(max);
const identifier = z.string().regex(/^[a-z][a-z0-9_-]{1,39}$/);
const model = z.string().trim().max(180).regex(/^$|^[A-Za-z0-9~_.:/-]+$/);
const period = z.union([z.iso.datetime({ offset: true }), z.literal("")]);
export const safeLink = z.string().max(400).refine((input) => {
  if (!input) return true;
  if (input.startsWith("/") && !input.startsWith("//") && !/[\\\u0000-\u0020]/u.test(input)) return true;
  try { const url = new URL(input); return url.protocol === "https:" && !url.username && !url.password; } catch { return false; }
}, "Use a local path or an HTTPS URL.");

export const featureDefaults = {
  registration: true, guest: true, welcome: true, analysis: true, summary: true, sentiment: true, categorization: true,
  search: true, filtering: true, history: true, bookmarks: true, reports: true, pdf: true, csv: true, excel: true,
  json: true, recharge: true, customRecharge: true, promotions: false, support: true, announcements: true, maintenance: false,
};
export type Feature = keyof typeof featureDefaults;
const featureFields = Object.fromEntries(Object.keys(featureDefaults).map((key) => [key, z.boolean()])) as Record<Feature, z.ZodBoolean>;

export const categoryIcons = ["folder", "message", "smile", "flag", "help", "idea"] as const;
export const categoryDefinition = z.object({
  id: identifier, name: text(75).min(1), description: text(300), instruction: text(350),
  color: z.enum(["neutral", "positive", "negative", "questions", "feedback", "spam"]), icon: z.enum(categoryIcons),
  active: z.boolean(), archived: z.boolean().default(false), order: integer(0, 1000),
});
export type CategoryDefinition = z.infer<typeof categoryDefinition>;

export const packageDefinition = z.object({
  id: identifier, name: text(60).min(1), description: text(220), quantity: integer(1, 100_000), bonus: integer(0, 100_000),
  overridePaise: integer(0, 2_147_483_647), discountPercent: integer(0, 95), order: integer(0, 1000),
  featured: z.boolean(), active: z.boolean(), promotional: z.boolean(), archived: z.boolean(), startsAt: period, endsAt: period,
}).refine((item) => !item.startsAt || !item.endsAt || Date.parse(item.startsAt) < Date.parse(item.endsAt), "Package start must precede its end.");

export const platformSchema = z.object({
  features: z.object(featureFields),
  tokens: z.object({
    welcome: integer(0, 1_000_000), welcomeExpiryDays: integer(0, 3650),
    maxPromotion: integer(0, 100_000),
    commentsPerToken: integer(1, 10000).default(100),
    basicMultiplier: z.number().min(.01).max(25).multipleOf(.01).default(1),
    advancedMultiplier: z.number().min(.01).max(25).multipleOf(.01).default(1.5),
    deepMultiplier: z.number().min(.01).max(25).multipleOf(.01).default(2.5),
    minimumAnalysisTokens: integer(0, 1000).default(1),
    reservationExpirationMinutes: integer(5, 1440).default(1440),
    freeMonthlyTokens: integer(0, 1_000_000).default(50),
    starterMonthlyTokens: integer(0, 1_000_000).default(500),
    proMonthlyTokens: integer(0, 1_000_000).default(2000),
    businessMonthlyTokens: integer(0, 1_000_000).default(10000),
    rolloverMonths: integer(0, 12).default(0),
    promotionalExpiryDays: integer(0, 3650).default(0),
    legacyConversionRatio: integer(0, 1000).default(0),
    usdToInr: z.number().min(0).max(1000).multipleOf(.01).default(0),
  }),
  pricing: z.object({
    paise: integer(1, 10_000), minTokens: integer(1, 100_000), maxTokens: integer(1, 100_000),
    minPaise: integer(100, 2_147_483_647), maxPaise: integer(100, 2_147_483_647),
    bonus: integer(0, 100_000), discountPercent: integer(0, 95), discountFrom: integer(1, 100_000),
    paymentMethods: z.string().regex(/^$|^(?:cc|dc|upi|nb|app)(?:,(?:cc|dc|upi|nb|app))*$/),
    message: text(500),
  }).refine((value) => value.maxTokens >= value.minTokens && value.maxPaise >= value.minPaise, "Recharge maximums must meet the minimums."),
  guest: z.object({
    attempts: integer(0, 100), maxComments: integer(1, 1000), resetDays: integer(0, 3650),
    categories: z.boolean(), summary: z.boolean(), export: z.boolean(), reports: z.boolean(),
  }),
  analysis: z.object({
    min: integer(1, 100000), default: integer(1, 100000), max: integer(1, 100000), maxMinutes: integer(0, 1440),
    concurrent: integer(1, 30), daily: integer(0, 1000), monthly: integer(0, 10_000),
    timeoutMinutes: integer(5, 1440), replies: z.boolean(), shorts: z.boolean(), live: z.boolean(),
  }).refine((value) => value.min <= value.default && value.default <= value.max, "Comment limits must be minimum ≤ default ≤ maximum."),
  ai: z.object({
    primary: model, fallbacks: z.array(model.min(1)).max(5), paid: z.boolean(), temperature: z.number().min(0).max(2),
    output: integer(500, 16000), batch: integer(1, 80), adaptive: z.boolean(), concurrent: integer(1, 2),
    retries: integer(0, 5), timeoutSeconds: integer(3, 25), keywords: z.boolean(), topics: z.boolean(), insights: z.boolean(),
  }).refine((value) => new Set(value.fallbacks).size === value.fallbacks.length && !value.fallbacks.includes(value.primary),
    "Fallback models must be distinct from each other and the primary model."),
  packages: z.array(packageDefinition).min(1).max(60).refine((items) => new Set(items.map(({ id }) => id)).size === items.length, "Package IDs must be unique."),
  categories: z.array(categoryDefinition).min(2).max(60).refine((items) =>
    new Set(items.map(({ id }) => id)).size === items.length &&
    ["other", "unclassified"].every((id) => items.some((item) => item.id === id && item.active && !item.archived)),
  "Category IDs must be unique. Other and Unclassified must stay active."),
  website: z.object({
    name: text(70).min(1), description: text(300), hero: text(150), subtitle: text(450), cta: text(45), email: z.union([z.email(), z.literal("")]),
    contact: text(500), footer: text(300), terms: text(6000), privacy: text(6000), refund: text(6000),
    faq: z.array(z.object({ question: text(150).min(1), answer: text(600).min(1) })).max(20),
    links: z.array(z.object({ label: text(60).min(1), url: safeLink.min(1) })).max(10),
  }),
  maintenance: z.object({ message: text(600), restoration: text(160) }),
});
export type Platform = z.infer<typeof platformSchema>;

const rules: Record<string, string> = {
  spam: "Spam, scams or unsolicited promotion", toxic: "Abuse or offensive language", requests: "Requests for future creator content",
  feature_requests: "Product feature requests", bug_reports: "Reports of a defect", suggestions: "Concrete recommendations",
  questions: "Genuine requests for information", feedback: "Detailed constructive feedback", funny: "Humor or entertainment",
  positive: "Praise or appreciation", negative: "Criticism or dissatisfaction", neutral: "General statements or observations",
  other: "Any remaining comment", unclassified: "Reserved for a missing classification",
};
export const defaultCategories: CategoryDefinition[] = [
  ...["spam", "toxic", "requests", "feature_requests", "bug_reports", "suggestions", "questions", "feedback", "funny", "positive", "negative", "neutral", "other", "unclassified"]
    .map((id, order) => ({
      id, order, name: categoryLabels[id as keyof typeof categoryLabels] ?? id, description: rules[id], instruction: rules[id], active: true, archived: false,
      color: (["spam", "questions", "feedback", "positive", "negative"].includes(id) ? id : "neutral") as CategoryDefinition["color"],
      icon: (id === "questions" ? "help" : id === "suggestions" ? "idea" : id === "spam" ? "flag" : "message") as CategoryDefinition["icon"],
    })),
];

export function platformDefaults(): Platform {
  const numeric = (value: string | undefined, fallback: number, max: number) => {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= max ? parsed : fallback;
  };
  const minTokens = numeric(process.env.RECHARGE_MIN_TOKENS, 4, 100_000);
  const maxTokens = Math.max(minTokens, numeric(process.env.RECHARGE_MAX_TOKENS, 100_000, 100_000));
  const minPaise = Math.max(100, numeric(process.env.CASHFREE_MIN_AMOUNT_PAISE, 100, 2_147_483_647));
  return {
    features: { ...featureDefaults }, tokens: { welcome: WELCOME_TOKENS, welcomeExpiryDays: 0, maxPromotion: 100_000, ...defaultTokenRates },
    pricing: { paise: PRICE_PER_TOKEN_PAISE, minTokens, maxTokens, minPaise,
      maxPaise: Math.max(minPaise, numeric(process.env.CASHFREE_MAX_AMOUNT_PAISE, 2_500_000, 2_147_483_647)),
      bonus: 0, discountPercent: 0, discountFrom: 1, paymentMethods: "", message: "" },
    guest: { attempts: DEFAULT_GUEST_ATTEMPTS, maxComments: 1000, resetDays: 0, categories: true, summary: true, export: true, reports: true },
    analysis: { min: 1, default: 100, max: 100000, maxMinutes: 0, concurrent: 5, daily: 0, monthly: 0, timeoutMinutes: 1440,
      replies: true, shorts: true, live: true },
    ai: { primary: "", fallbacks: [], paid: false, temperature: 0.2,
      output: 4096, batch: 30, adaptive: true, concurrent: 1, retries: 2, timeoutSeconds: 19, keywords: true, topics: true, insights: true },
    packages: [200, 500, 1000].map((quantity, index) => ({
      id: ["starter", "standard", "professional"][index], name: ["Starter", "Standard", "Professional"][index], quantity,
      description: "", bonus: 0, overridePaise: 0, discountPercent: 0, order: index,
      featured: false, active: true, promotional: false, archived: false, startsAt: "", endsAt: "",
    })),
    categories: defaultCategories.filter(({ id }) => id === "unclassified" || categories.some((category) => category === id)),
    website: { name: "CommentIQ", description: "Audience research for YouTube creators.", hero: "", subtitle: "", cta: "",
      email: "", contact: "", footer: "", terms: "", privacy: "", refund: "", faq: [], links: [] },
    maintenance: { message: "CommentIQ is temporarily unavailable while we perform maintenance.", restoration: "" },
  };
}

export const announcementSchema = z.object({
  id: z.uuid().optional(), title: text(100).min(1), message: text(650).min(1),
  kind: z.enum(["announcement", "maintenance", "promotion", "free-tokens", "feature", "service"]),
  audience: z.enum(["all", "guest", "registered", "selected", "low"]),
  placement: z.enum(["all", "home", "workspace", "recharge"]),
  userIds: z.array(z.string().regex(/^[a-f0-9]{24}$/i)).max(500), lowBalance: integer(0, 10000),
  startsAt: period, endsAt: period, actionLabel: text(60), actionUrl: safeLink, active: z.boolean(),
}).refine((item) => (!item.startsAt || !item.endsAt || Date.parse(item.startsAt) < Date.parse(item.endsAt)) &&
  (item.audience !== "selected" || item.userIds.length > 0), "Choose a valid date window and audience.");

