export interface Env {
  DB: D1Database;
  PHOTOS: R2Bucket;
  JOBS: Queue<Job>;
  ASSETS: Fetcher;

  // vars (wrangler.jsonc)
  MONTHLY_ALERT_USD: string;
  MONTHLY_CAP_USD: string;

  // secrets (wrangler secret put ...)
  ANTHROPIC_API_KEY?: string;
  GOOGLE_BOOKS_API_KEY?: string; // optional: avoids Google Books' anonymous rate limits
  HOUSEHOLD_PASSWORD?: string;
  GUEST_PASSWORD?: string; // optional: view-only access
  SESSION_SECRET?: string;

  // local testing only: point the Claude client at a stand-in server
  ANTHROPIC_BASE_URL?: string;
}

/** Background jobs carried by the queue. baseUrl lets jobs build signed image URLs for Claude. */
export type Job =
  | { type: 'read_crop'; cropId: number; baseUrl: string }
  | { type: 'match'; placementIds: number[] }
  | { type: 'classify'; workIds: number[] }
  | { type: 'compare_crop'; runId: number; baseUrl: string }
  | { type: 'relookup'; reviewIds: number[] }
  | { type: 'covers' }
  | { type: 'cover_search' }
  | { type: 'backup_table'; stamp: string; table: string };
