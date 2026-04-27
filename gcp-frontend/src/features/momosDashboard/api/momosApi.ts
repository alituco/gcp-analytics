import { apiGet } from "@/src/lib/api/client";

// ── Backend response types ────────────────────────────────────────────────────

export interface BackendMomosStore {
  outlet_id: string;
  store_number: number | null;
  outlet_name: string;
  momos_score_rank: number | null;
  momos_score: number | null;
  momos_score_max: number | null;
  total_reviews: number;
  avg_rating: number;
  csat: number | null;
  reply_rate: number | null;
  resolution_rate: number | null;
  reviews_online_rep: number | null;
  avg_rating_online_rep: number | null;
  csat_online_rep: number | null;
  reviews_3pd: number | null;
  avg_rating_3pd: number | null;
  csat_3pd: number | null;
  reviews_surveys: number | null;
  avg_rating_surveys: number | null;
  csat_surveys: number | null;
  stars_5: number | null;
  stars_4: number | null;
  stars_3: number | null;
  stars_2: number | null;
  stars_1: number | null;
  boosted_reviews: number | null;
  lifetime_reviews: number | null;
  lifetime_avg_rating: number | null;
  resolution_rate_online_rep: number | null;
  resolution_rate_3pd: number | null;
  resolution_rate_surveys: number | null;
  nps: number | null;
  period_start: string;
  period_end: string;
}

export interface BackendMomosSummary {
  period_start: string;
  period_end: string;
  store_count: number;
  avg_momos_score: number | null;
  avg_rating: number;
  total_reviews: number;
  avg_reply_rate: number | null;
  avg_resolution_rate: number | null;
  avg_csat: number | null;
  avg_nps: number | null;
}

export interface BackendMomosTrendPoint {
  period_end: string;
  avg_rating: number;
  total_reviews: number;
  avg_csat: number | null;
}

interface ScorecardResponse {
  stores: BackendMomosStore[];
  summary: BackendMomosSummary | null;
  trend: BackendMomosTrendPoint[];
}

// ── API call ──────────────────────────────────────────────────────────────────

export async function fetchMomosScorecard(
  period?: string,
): Promise<ScorecardResponse> {
  const url = period
    ? `/api/rusty/momos/scorecard?period=${period}`
    : "/api/rusty/momos/scorecard";
  const data = await apiGet<ScorecardResponse>(url);
  return {
    stores: data.stores ?? [],
    summary: data.summary ?? null,
    trend: data.trend ?? [],
  };
}

// ── Derived UI types ──────────────────────────────────────────────────────────

export interface MomosStore {
  outletId: string;
  storeNumber: number | null;
  outletName: string;
  storeName: string; // short label without TX/state
  rank: number | null;
  score: number | null;
  scoreMax: number | null;
  totalReviews: number;
  avgRating: number;
  csat: number | null;
  replyRate: number | null;
  resolutionRate: number | null;
  reviewsOnlineRep: number | null;
  avgRatingOnlineRep: number | null;
  csatOnlineRep: number | null;
  reviews3pd: number | null;
  avgRating3pd: number | null;
  csat3pd: number | null;
  reviewsSurveys: number | null;
  avgRatingSurveys: number | null;
  csatSurveys: number | null;
  stars5: number | null;
  stars4: number | null;
  stars3: number | null;
  stars2: number | null;
  stars1: number | null;
  boostedReviews: number | null;
  lifetimeReviews: number | null;
  lifetimeAvgRating: number | null;
  resolutionRateOnlineRep: number | null;
  resolutionRate3pd: number | null;
  resolutionRateSurveys: number | null;
  nps: number | null;
  periodStart: string;
  periodEnd: string;
}

export function mapStore(b: BackendMomosStore): MomosStore {
  // "3826 - Hurst, TX" → "Hurst, TX"  (drop leading store number)
  const storeName =
    b.outlet_name.replace(/^\d{2,5}\s*-\s*/, "").trim() || b.outlet_name;

  return {
    outletId: b.outlet_id,
    storeNumber: b.store_number,
    outletName: b.outlet_name,
    storeName,
    rank: b.momos_score_rank,
    score: b.momos_score,
    scoreMax: b.momos_score_max,
    totalReviews: b.total_reviews,
    avgRating: b.avg_rating,
    csat: b.csat,
    replyRate: b.reply_rate,
    resolutionRate: b.resolution_rate,
    reviewsOnlineRep: b.reviews_online_rep,
    avgRatingOnlineRep: b.avg_rating_online_rep,
    csatOnlineRep: b.csat_online_rep,
    reviews3pd: b.reviews_3pd,
    avgRating3pd: b.avg_rating_3pd,
    csat3pd: b.csat_3pd,
    reviewsSurveys: b.reviews_surveys,
    avgRatingSurveys: b.avg_rating_surveys,
    csatSurveys: b.csat_surveys,
    stars5: b.stars_5,
    stars4: b.stars_4,
    stars3: b.stars_3,
    stars2: b.stars_2,
    stars1: b.stars_1,
    boostedReviews: b.boosted_reviews,
    lifetimeReviews: b.lifetime_reviews,
    lifetimeAvgRating: b.lifetime_avg_rating,
    resolutionRateOnlineRep: b.resolution_rate_online_rep,
    resolutionRate3pd: b.resolution_rate_3pd,
    resolutionRateSurveys: b.resolution_rate_surveys,
    nps: b.nps,
    periodStart: b.period_start,
    periodEnd: b.period_end,
  };
}
