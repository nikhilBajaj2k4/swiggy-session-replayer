import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseCurlCommand } from "./curl.js";
import { RunManager } from "./runner.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "..");
const clientDistDir = path.join(rootDir, "dist");

const app = express();
const manager = new RunManager();

app.use(express.json({ limit: "1mb" }));

function sendError(response, error, status = 400) {
  response.status(status).json({
    error: error instanceof Error ? error.message : String(error)
  });
}

function extractCurlText(request) {
  return typeof request.body?.curlText === "string" ? request.body.curlText : "";
}

app.post("/api/session/parse-curl", async (request, response) => {
  try {
    const parsed = parseCurlCommand(extractCurlText(request));
    manager.registerSession(parsed.sessionId, parsed.requestConfig);
    response.json({
      sessionId: parsed.sessionId,
      summary: parsed.summary
    });
  } catch (error) {
    sendError(response, error);
  }
});

app.post("/api/runs", async (request, response) => {
  try {
    const sessionId = request.body?.sessionId;
    if (!sessionId) {
      throw new Error("sessionId is required.");
    }

    const startOrderId = typeof request.body?.startOrderId === "string" ? request.body.startOrderId : "";
    const run = await manager.startRun({ sessionId, startCursor: startOrderId });
    response.status(201).json({ run });
  } catch (error) {
    const status = error instanceof Error && error.message.includes("Only one active run") ? 409 : 400;
    sendError(response, error, status);
  }
});

app.post("/api/runs/:runId/refresh-session", async (request, response) => {
  try {
    const parsed = parseCurlCommand(extractCurlText(request));
    await manager.refreshSession(request.params.runId, parsed.sessionId, parsed.requestConfig);
    response.json({
      runId: request.params.runId,
      sessionId: parsed.sessionId,
      summary: parsed.summary
    });
  } catch (error) {
    sendError(response, error);
  }
});

app.post("/api/runs/:runId/pause", async (request, response) => {
  try {
    const run = await manager.pauseRun(request.params.runId);
    response.json({ run });
  } catch (error) {
    sendError(response, error);
  }
});

app.post("/api/runs/:runId/resume", async (request, response) => {
  try {
    const manualCursor = typeof request.body?.manualCursor === "string" ? request.body.manualCursor : "";
    const run = await manager.resumeRun(request.params.runId, manualCursor);
    response.json({ run });
  } catch (error) {
    const status = error instanceof Error && error.message.includes("Only one active run") ? 409 : 400;
    sendError(response, error, status);
  }
});

app.get("/api/runs", async (_request, response) => {
  try {
    const runs = await manager.listRuns();
    const orderDatabase = await manager.getOrderDatabaseSummary();
    response.json({ runs, orderDatabase });
  } catch (error) {
    sendError(response, error, 500);
  }
});

app.get("/api/runs/:runId", async (request, response) => {
  try {
    const run = await manager.getRun(request.params.runId);
    response.json({ run });
  } catch (error) {
    sendError(response, error, 404);
  }
});

app.get("/api/runs/:runId/steps/:stepIndex", async (request, response) => {
  try {
    const step = await manager.getStep(request.params.runId, request.params.stepIndex);
    response.json(step);
  } catch (error) {
    sendError(response, error, 404);
  }
});

if (fs.existsSync(clientDistDir)) {
  app.use(express.static(clientDistDir));
  app.get("*", (_request, response) => {
    response.sendFile(path.join(clientDistDir, "index.html"));
  });
}

const port = Number(process.env.PORT || 3001);

await manager.initialize();

app.listen(port, () => {
  console.log(`Swiggy runner API listening on http://localhost:${port}`);
});
