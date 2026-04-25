import fs from "node:fs/promises";
import path from "node:path";
import { DATA_DIR, ORDER_CSV_PATH, ORDER_DATABASE_PATH, RUNS_DIR } from "./constants.js";

async function ensureDirectory(directory) {
  await fs.mkdir(directory, { recursive: true });
}

export async function ensureStorage() {
  await ensureDirectory(DATA_DIR);
  await ensureDirectory(RUNS_DIR);
  try {
    await fs.access(ORDER_DATABASE_PATH);
  } catch (error) {
    if (error && typeof error === "object" && error.code !== "ENOENT") {
      throw error;
    }

    await fs.writeFile(
      ORDER_DATABASE_PATH,
      `${JSON.stringify(createEmptyOrderDatabase(), null, 2)}\n`,
      "utf8"
    );
  }

  try {
    await fs.access(ORDER_CSV_PATH);
  } catch (error) {
    if (error && typeof error === "object" && error.code !== "ENOENT") {
      throw error;
    }

    const database = await loadOrderDatabase();
    await fs.writeFile(ORDER_CSV_PATH, buildOrderCsv(database), "utf8");
  }
}

export function createEmptyOrderDatabase() {
  return {
    version: 1,
    updatedAt: "",
    totalPages: 0,
    totalOrders: 0,
    pages: [],
    orders: []
  };
}

function csvEscape(value) {
  const text = value === undefined || value === null ? "" : String(value);
  if (text.includes('"') || text.includes(",") || text.includes("\n")) {
    return `"${text.replace(/"/g, '""')}"`;
  }

  return text;
}

function buildItemsSummary(order) {
  const items = Array.isArray(order?.order_items) ? order.order_items : [];
  return items
    .map((item) => {
      const quantity = item?.quantity ? `${item.quantity}x ` : "";
      return `${quantity}${item?.name ?? ""}`.trim();
    })
    .filter(Boolean)
    .join(" | ");
}

export function mapOrderRecordToCsvRow(orderRecord) {
  const order = orderRecord?.data ?? {};
  return {
    runId: orderRecord?.runId ?? "",
    stepIndex: orderRecord?.stepIndex ?? "",
    attempt: orderRecord?.attempt ?? "",
    requestedCursor: orderRecord?.requestedCursor ?? "",
    nextOrderId: orderRecord?.nextOrderId ?? "",
    savedAt: orderRecord?.savedAt ?? "",
    orderId: orderRecord?.orderId ?? order?.order_id ?? "",
    orderTime: order?.order_time ?? "",
    restaurantName: order?.restaurant_name ?? "",
    restaurantArea: order?.restaurant_area_name ?? order?.restaurant_locality ?? "",
    orderStatus: order?.order_status ?? "",
    deliveryStatus: order?.order_delivery_status ?? "",
    orderTotal: order?.order_total ?? "",
    itemTotal: order?.item_total ?? "",
    paymentMethod: order?.payment_method ?? "",
    couponCode: order?.coupon_code ?? order?.coupon_applied ?? "",
    customerName: order?.delivery_address?.name ?? "",
    city: order?.delivery_address?.city ?? "",
    area: order?.delivery_address?.area ?? "",
    items: buildItemsSummary(order)
  };
}

export function buildOrderCsv(database) {
  const headers = [
    "runId",
    "stepIndex",
    "attempt",
    "requestedCursor",
    "nextOrderId",
    "savedAt",
    "orderId",
    "orderTime",
    "restaurantName",
    "restaurantArea",
    "orderStatus",
    "deliveryStatus",
    "orderTotal",
    "itemTotal",
    "paymentMethod",
    "couponCode",
    "customerName",
    "city",
    "area",
    "items"
  ];

  const lines = [headers.join(",")];
  for (const orderRecord of database.orders) {
    const row = mapOrderRecordToCsvRow(orderRecord);
    lines.push(headers.map((header) => csvEscape(row[header])).join(","));
  }

  return `${lines.join("\n")}\n`;
}

export function getRunDirectory(runId) {
  return path.join(RUNS_DIR, runId);
}

export function getRunManifestPath(runId) {
  return path.join(getRunDirectory(runId), "manifest.json");
}

export function getRunResponsesDirectory(runId) {
  return path.join(getRunDirectory(runId), "responses");
}

export async function writeManifest(manifest) {
  await ensureDirectory(getRunDirectory(manifest.runId));
  await fs.writeFile(
    getRunManifestPath(manifest.runId),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8"
  );
}

export async function loadManifest(runId) {
  const manifestText = await fs.readFile(getRunManifestPath(runId), "utf8");
  return JSON.parse(manifestText);
}

export async function listRunIds() {
  try {
    const entries = await fs.readdir(RUNS_DIR, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") {
      return [];
    }

    throw error;
  }
}

export async function listManifests() {
  const runIds = await listRunIds();
  const manifests = await Promise.all(
    runIds.map(async (runId) => {
      try {
        return await loadManifest(runId);
      } catch (error) {
        return null;
      }
    })
  );

  return manifests
    .filter(Boolean)
    .sort((left, right) => new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime());
}

export async function writeStepResponse(runId, stepIndex, attempt, rawText) {
  const responsesDir = getRunResponsesDirectory(runId);
  await ensureDirectory(responsesDir);
  const fileName = `step-${String(stepIndex).padStart(4, "0")}-attempt-${attempt}.json`;
  const absolutePath = path.join(responsesDir, fileName);
  await fs.writeFile(absolutePath, rawText, "utf8");
  return {
    fileName,
    absolutePath
  };
}

export async function readStepResponse(runId, fileName) {
  return fs.readFile(path.join(getRunResponsesDirectory(runId), fileName), "utf8");
}

export async function loadOrderDatabase() {
  try {
    const contents = await fs.readFile(ORDER_DATABASE_PATH, "utf8");
    return JSON.parse(contents);
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") {
      return createEmptyOrderDatabase();
    }

    throw error;
  }
}

export async function writeOrderDatabase(database) {
  await fs.writeFile(ORDER_DATABASE_PATH, `${JSON.stringify(database, null, 2)}\n`, "utf8");
  await fs.writeFile(ORDER_CSV_PATH, buildOrderCsv(database), "utf8");
}

export async function appendOrdersToDatabase({ pageEntry, orders }) {
  const database = await loadOrderDatabase();
  database.pages.push(pageEntry);
  database.orders.push(...orders);
  database.totalPages = database.pages.length;
  database.totalOrders = database.orders.length;
  database.updatedAt = pageEntry.savedAt;
  await writeOrderDatabase(database);
  return database;
}
