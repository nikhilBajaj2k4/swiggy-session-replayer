export const DATA_DIR = "data";
export const RUNS_DIR = "data/runs";
export const ORDER_DATABASE_PATH = "data/order-database.json";
export const ORDER_CSV_PATH = "data/order-database.csv";
export const STEP_DELAY_MS = 2000;
export const RETRY_LIMIT = 3;
export const RUN_STATUSES = {
  RUNNING: "running",
  PAUSED: "paused",
  COMPLETED: "completed"
};

export const HEADER_ALLOWLIST = new Set([
  "__fetch_req__",
  "accept",
  "accept-language",
  "cache-control",
  "content-type",
  "cookie",
  "platform",
  "pragma",
  "priority",
  "referer",
  "sec-ch-ua",
  "sec-ch-ua-mobile",
  "sec-ch-ua-platform",
  "sec-fetch-dest",
  "sec-fetch-mode",
  "sec-fetch-site",
  "user-agent",
  "user-id"
]);
