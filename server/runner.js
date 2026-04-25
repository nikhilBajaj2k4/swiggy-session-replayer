import { RETRY_LIMIT, RUN_STATUSES, STEP_DELAY_MS } from "./constants.js";
import { buildPagedUrl } from "./curl.js";
import {
  appendOrdersToDatabase,
  ensureStorage,
  listManifests,
  loadManifest,
  loadOrderDatabase,
  readStepResponse,
  writeManifest,
  writeStepResponse
} from "./storage.js";
import { createRunId, parseJsonSafely, toCursorValue, wait } from "./utils.js";

function createManifest(runId, startCursor) {
  const now = new Date().toISOString();
  return {
    runId,
    status: RUN_STATUSES.RUNNING,
    startedAt: now,
    updatedAt: now,
    completedAt: "",
    pausedReason: "",
    startCursor,
    nextCursor: startCursor,
    savedNextOrderId: startCursor,
    resumeCursor: startCursor,
    lastSuccessfulCursor: "",
    retryLimit: RETRY_LIMIT,
    delayMs: STEP_DELAY_MS,
    orderDatabasePath: "data/order-database.json",
    savedOrderPages: 0,
    savedOrderRecords: 0,
    stepCount: 0,
    steps: []
  };
}

export function analyzeStep({ rawText, httpStatus, requestedCursor, fetchError }) {
  const parsed = parseJsonSafely(rawText);
  const payload = parsed.ok ? parsed.value : null;
  const orders = Array.isArray(payload?.data?.orders) ? payload.data.orders : null;
  const orderCount = orders ? orders.length : 0;
  const firstOrderId = orderCount > 0 ? toCursorValue(orders[0]?.order_id) : "";
  const lastOrderId = orderCount > 0 ? toCursorValue(orders[orderCount - 1]?.order_id) : "";
  const statusCode = typeof payload?.statusCode === "number" ? payload.statusCode : null;
  const statusMessage = typeof payload?.statusMessage === "string" ? payload.statusMessage : "";
  const baseStep = {
    httpStatus,
    statusCode,
    orderCount,
    firstOrderId,
    lastOrderId,
    requestedCursor
  };

  if (fetchError) {
    return {
      ...baseStep,
      result: "failed",
      errorMessage: fetchError
    };
  }

  if (!parsed.ok) {
    return {
      ...baseStep,
      result: "failed",
      errorMessage: `Response was not valid JSON: ${parsed.error}`
    };
  }

  if (httpStatus < 200 || httpStatus >= 300) {
    return {
      ...baseStep,
      result: "failed",
      errorMessage: statusMessage || `HTTP ${httpStatus}`
    };
  }

  if (statusCode !== 0) {
    return {
      ...baseStep,
      result: "failed",
      errorMessage: statusMessage || "statusCode was not 0"
    };
  }

  if (!orders) {
    return {
      ...baseStep,
      result: "failed",
      errorMessage: "Response did not contain data.orders"
    };
  }

  if (orders.length === 0) {
    return {
      ...baseStep,
      result: "completed",
      errorMessage: ""
    };
  }

  if (!lastOrderId) {
    return {
      ...baseStep,
      result: "failed",
      errorMessage: "The page did not expose a last order_id cursor"
    };
  }

  return {
    ...baseStep,
    result: "success",
    errorMessage: "",
    orders
  };
}

export function buildOrderDatabaseWrite({ runId, step, analyzed }) {
  const nextOrderId = analyzed.lastOrderId;
  const orderObjects = analyzed.orders ?? [];
  return {
    pageEntry: {
      runId,
      stepIndex: step.stepIndex,
      attempt: step.attempt,
      requestedCursor: step.requestedCursor,
      nextOrderId,
      savedAt: step.savedAt,
      fileName: step.fileName,
      orderCount: step.orderCount,
      orderIds: orderObjects.map((order) => toCursorValue(order?.order_id)).filter(Boolean)
    },
    orders: orderObjects.map((order) => ({
      runId,
      stepIndex: step.stepIndex,
      attempt: step.attempt,
      requestedCursor: step.requestedCursor,
      nextOrderId,
      savedAt: step.savedAt,
      orderId: toCursorValue(order?.order_id),
      data: order
    }))
  };
}

export class RunManager {
  constructor() {
    this.sessions = new Map();
    this.runSessions = new Map();
    this.activeRun = null;
  }

  async initialize() {
    await ensureStorage();
  }

  registerSession(sessionId, requestConfig) {
    this.sessions.set(sessionId, requestConfig);
    return sessionId;
  }

  bindRunToSession(runId, sessionId) {
    this.runSessions.set(runId, sessionId);
  }

  getRunSession(runId) {
    const sessionId = this.runSessions.get(runId);
    if (!sessionId) {
      return null;
    }

    return this.sessions.get(sessionId) ?? null;
  }

  augmentManifest(manifest) {
    return {
      ...manifest,
      savedNextOrderId: manifest.savedNextOrderId ?? manifest.nextCursor ?? "",
      orderDatabasePath: manifest.orderDatabasePath ?? "data/order-database.json",
      savedOrderPages: manifest.savedOrderPages ?? 0,
      savedOrderRecords: manifest.savedOrderRecords ?? 0,
      sessionBound: this.runSessions.has(manifest.runId)
    };
  }

  async listRuns() {
    const manifests = await listManifests();
    return manifests.map((manifest) => this.augmentManifest(manifest));
  }

  async getRun(runId) {
    const manifest = await loadManifest(runId);
    return this.augmentManifest(manifest);
  }

  async getStep(runId, stepIndex) {
    const manifest = await loadManifest(runId);
    const step = manifest.steps.find((entry) => entry.stepIndex === Number(stepIndex));
    if (!step) {
      throw new Error("Step not found.");
    }

    const rawText = await readStepResponse(runId, step.fileName);
    const parsed = parseJsonSafely(rawText);
    return {
      step,
      rawText,
      prettyJson: parsed.ok ? parsed.value : null
    };
  }

  async getOrderDatabaseSummary() {
    const database = await loadOrderDatabase();
    const numericTotals = database.orders
      .map((orderRecord) => Number(orderRecord.data?.order_total ?? 0))
      .filter((value) => !Number.isNaN(value));
    const totalAmount = numericTotals.reduce((sum, value) => sum + value, 0);
    const averageAmount = numericTotals.length ? totalAmount / numericTotals.length : 0;
    const minAmount = numericTotals.length ? Math.min(...numericTotals) : 0;
    const maxAmount = numericTotals.length ? Math.max(...numericTotals) : 0;

    const monthlyTotalsMap = new Map();
    for (const orderRecord of database.orders) {
      const orderTime = String(orderRecord.data?.order_time ?? "");
      const monthKey = orderTime.slice(0, 7);
      const value = Number(orderRecord.data?.order_total ?? 0);
      if (!monthKey || Number.isNaN(value)) {
        continue;
      }

      monthlyTotalsMap.set(monthKey, (monthlyTotalsMap.get(monthKey) ?? 0) + value);
    }

    const monthlyTotals = [...monthlyTotalsMap.entries()]
      .sort((left, right) => right[0].localeCompare(left[0]))
      .map(([month, total]) => ({ month, total }));

    return {
      path: "data/order-database.json",
      csvPath: "data/order-database.csv",
      updatedAt: database.updatedAt,
      totalPages: database.totalPages,
      totalOrders: database.totalOrders,
      totalAmount,
      averageAmount,
      minAmount,
      maxAmount,
      monthlyTotals,
      rows: database.orders.map((orderRecord) => ({
        runId: orderRecord.runId,
        stepIndex: orderRecord.stepIndex,
        savedAt: orderRecord.savedAt,
        orderId: orderRecord.orderId,
        nextOrderId: orderRecord.nextOrderId,
        orderTime: orderRecord.data?.order_time ?? "",
        restaurantName: orderRecord.data?.restaurant_name ?? "",
        area: orderRecord.data?.restaurant_area_name ?? orderRecord.data?.restaurant_locality ?? "",
        orderStatus: orderRecord.data?.order_status ?? "",
        paymentMethod: orderRecord.data?.payment_method ?? "",
        orderTotal: orderRecord.data?.order_total ?? "",
        items: (Array.isArray(orderRecord.data?.order_items) ? orderRecord.data.order_items : [])
          .map((item) => {
            const quantity = item?.quantity ? `${item.quantity}x ` : "";
            return `${quantity}${item?.name ?? ""}`.trim();
          })
          .filter(Boolean)
          .join(" | ")
      }))
    };
  }

  async startRun({ sessionId, startCursor = "" }) {
    if (this.activeRun) {
      throw new Error("Only one active run is allowed at a time.");
    }

    const requestConfig = this.sessions.get(sessionId);
    if (!requestConfig) {
      throw new Error("Session not found. Parse the cURL again first.");
    }

    const runId = createRunId();
    const startValue = toCursorValue(startCursor);
    const manifest = createManifest(runId, startValue);
    await writeManifest(manifest);
    this.bindRunToSession(runId, sessionId);
    this.launchRun(runId, startValue);
    return this.augmentManifest(manifest);
  }

  async refreshSession(runId, sessionId, requestConfig) {
    await loadManifest(runId);
    this.sessions.set(sessionId, requestConfig);
    this.bindRunToSession(runId, sessionId);
    return {
      runId,
      sessionId
    };
  }

  async pauseRun(runId, reason = "Paused by user.") {
    const manifest = await loadManifest(runId);
    manifest.status = RUN_STATUSES.PAUSED;
    manifest.pausedReason = reason;
    manifest.updatedAt = new Date().toISOString();
    manifest.resumeCursor = this.activeRun?.runId === runId ? this.activeRun.cursor : manifest.resumeCursor;
    await writeManifest(manifest);

    if (this.activeRun?.runId === runId) {
      this.activeRun.pauseRequested = true;
      this.activeRun.abortController.abort();
      this.activeRun = null;
    }

    return this.augmentManifest(manifest);
  }

  async resumeRun(runId, manualCursor = "") {
    if (this.activeRun) {
      throw new Error("Only one active run is allowed at a time.");
    }

    const requestConfig = this.getRunSession(runId);
    if (!requestConfig) {
      throw new Error("No in-memory session is bound to this run. Refresh the session from a new cURL first.");
    }

    const manifest = await loadManifest(runId);
    const resumeCursor = manualCursor.trim()
      ? toCursorValue(manualCursor)
      : toCursorValue(manifest.resumeCursor || manifest.nextCursor);

    manifest.status = RUN_STATUSES.RUNNING;
    manifest.pausedReason = "";
    manifest.updatedAt = new Date().toISOString();
    manifest.resumeCursor = resumeCursor;
    await writeManifest(manifest);
    this.launchRun(runId, resumeCursor);
    return this.augmentManifest(manifest);
  }

  launchRun(runId, cursor) {
    const abortController = new AbortController();
    this.activeRun = {
      runId,
      cursor,
      abortController,
      pauseRequested: false
    };

    void this.executeRun(runId).catch(async (error) => {
      if (error?.name === "AbortError") {
        return;
      }

      const manifest = await loadManifest(runId);
      manifest.status = RUN_STATUSES.PAUSED;
      manifest.pausedReason = error instanceof Error ? error.message : String(error);
      manifest.updatedAt = new Date().toISOString();
      await writeManifest(manifest);
      this.activeRun = null;
    });
  }

  async executeRun(runId) {
    const state = this.activeRun;
    if (!state || state.runId !== runId) {
      return;
    }

    let attempt = 0;

    while (this.activeRun?.runId === runId && !this.activeRun.pauseRequested) {
      const manifest = await loadManifest(runId);
      const requestConfig = this.getRunSession(runId);

      if (!requestConfig) {
        throw new Error("The active session was lost. Paste a new cURL and resume the run.");
      }

      try {
        await wait(STEP_DELAY_MS, this.activeRun.abortController.signal);
      } catch (error) {
        if (error?.name === "AbortError") {
          return;
        }
        throw error;
      }

      const requestedCursor = this.activeRun.cursor;
      const stepIndex = manifest.steps.length + 1;
      attempt += 1;

      let rawText = "";
      let httpStatus = 0;
      let fetchError = "";

      try {
        const response = await fetch(buildPagedUrl(requestConfig.requestUrl, requestedCursor), {
          headers: requestConfig.headers,
          signal: this.activeRun.abortController.signal
        });
        httpStatus = response.status;
        rawText = await response.text();
      } catch (error) {
        if (error?.name === "AbortError") {
          return;
        }

        fetchError = error instanceof Error ? error.message : String(error);
        rawText = `${JSON.stringify({ fetchError, requestedCursor }, null, 2)}\n`;
      }

      const analyzed = analyzeStep({ rawText, httpStatus, requestedCursor, fetchError });

      const { fileName } = await writeStepResponse(runId, stepIndex, attempt, rawText);
      const step = {
        stepIndex,
        attempt,
        requestedCursor,
        httpStatus: analyzed.httpStatus,
        statusCode: analyzed.statusCode,
        orderCount: analyzed.orderCount,
        firstOrderId: analyzed.firstOrderId,
        lastOrderId: analyzed.lastOrderId,
        result: analyzed.result,
        savedAt: new Date().toISOString(),
        fileName,
        errorMessage: analyzed.errorMessage
      };

      manifest.steps.push(step);
      manifest.stepCount = manifest.steps.length;
      manifest.updatedAt = step.savedAt;

      if (analyzed.result === "success") {
        const databaseWrite = buildOrderDatabaseWrite({ runId, step, analyzed });
        const database = await appendOrdersToDatabase(databaseWrite);
        manifest.savedOrderPages = database.totalPages;
        manifest.savedOrderRecords = database.totalOrders;
        const successfulRequestedCursors = new Set(
          manifest.steps.filter((entry) => entry.result === "success").map((entry) => entry.requestedCursor)
        );

        if (successfulRequestedCursors.has(analyzed.lastOrderId)) {
          manifest.status = RUN_STATUSES.PAUSED;
          manifest.pausedReason = `Detected a repeated next cursor (${analyzed.lastOrderId}).`;
          manifest.resumeCursor = analyzed.lastOrderId;
          manifest.nextCursor = analyzed.lastOrderId;
          manifest.savedNextOrderId = analyzed.lastOrderId;
          manifest.lastSuccessfulCursor = requestedCursor;
          await writeManifest(manifest);
          this.activeRun = null;
          return;
        }

        manifest.lastSuccessfulCursor = requestedCursor;
        manifest.nextCursor = analyzed.lastOrderId;
        manifest.savedNextOrderId = analyzed.lastOrderId;
        manifest.resumeCursor = analyzed.lastOrderId;
        attempt = 0;
        await writeManifest(manifest);
        this.activeRun.cursor = analyzed.lastOrderId;
        attempt = 0;
        continue;
      }

      if (analyzed.result === "completed") {
        manifest.status = RUN_STATUSES.COMPLETED;
        manifest.completedAt = step.savedAt;
        manifest.resumeCursor = "";
        manifest.nextCursor = "";
        manifest.savedNextOrderId = "";
        manifest.pausedReason = "";
        await writeManifest(manifest);
        this.activeRun = null;
        attempt = 0;
        return;
      }

      manifest.resumeCursor = requestedCursor;
      manifest.nextCursor = requestedCursor;
      manifest.savedNextOrderId = manifest.savedNextOrderId || requestedCursor;

      if (attempt >= RETRY_LIMIT) {
        manifest.status = RUN_STATUSES.PAUSED;
        manifest.pausedReason = analyzed.errorMessage || "The run paused after repeated failures.";
        await writeManifest(manifest);
        this.activeRun = null;
        return;
      }

      await writeManifest(manifest);
    }
  }
}
