import crypto from "node:crypto";

export function createRunId() {
  return `run_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
}

export function createSessionId() {
  return `session_${crypto.randomUUID()}`;
}

export function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);

    function onAbort() {
      cleanup();
      const error = new Error("Aborted");
      error.name = "AbortError";
      reject(error);
    }

    function cleanup() {
      clearTimeout(timeoutId);
      signal?.removeEventListener("abort", onAbort);
    }

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

export function maskValue(value, visibleStart = 18, visibleEnd = 8) {
  if (!value) {
    return "";
  }

  if (value.length <= visibleStart + visibleEnd) {
    return `${value.slice(0, visibleStart)}***`;
  }

  return `${value.slice(0, visibleStart)}***${value.slice(-visibleEnd)}`;
}

export function parseJsonSafely(rawText) {
  try {
    return {
      ok: true,
      value: JSON.parse(rawText)
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

export function toCursorValue(value) {
  if (value === undefined || value === null) {
    return "";
  }

  return String(value).trim();
}
