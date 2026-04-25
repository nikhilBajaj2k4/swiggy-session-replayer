import { parse as parseShell } from "shell-quote";
import { HEADER_ALLOWLIST } from "./constants.js";
import { createSessionId, maskValue, toCursorValue } from "./utils.js";

const FLAGS_WITH_VALUE = new Set([
  "-A",
  "--user-agent",
  "-b",
  "--cookie",
  "-e",
  "--referer",
  "-H",
  "--header",
  "-X",
  "--request",
  "--url",
  "--data",
  "--data-raw",
  "--data-binary",
  "--data-urlencode",
  "--form"
]);

function normalizeCurlText(curlText) {
  return curlText.replace(/\\\r?\n/g, " ").replace(/\s+/g, " ").trim();
}

function assertStringToken(token) {
  if (typeof token === "string") {
    return token;
  }

  throw new Error("Only browser Copy as cURL (bash) input is supported.");
}

function parseHeaderLine(headerLine) {
  const separatorIndex = headerLine.indexOf(":");
  if (separatorIndex === -1) {
    return null;
  }

  const name = headerLine.slice(0, separatorIndex).trim().toLowerCase();
  const value = headerLine.slice(separatorIndex + 1).trim();
  return { name, value };
}

function buildSummary(url, headers, cookie) {
  return {
    sessionId: createSessionId(),
    endpointUrl: url.origin + url.pathname,
    fullUrl: url.toString(),
    currentOrderId: toCursorValue(url.searchParams.get("order_id")),
    userId: headers["user-id"] ?? "",
    cookieDetected: Boolean(cookie),
    cookiePreview: maskValue(cookie),
    cookieEntryCount: cookie
      ? cookie
          .split(";")
          .map((part) => part.trim())
          .filter(Boolean).length
      : 0,
    recognizedHeaders: Object.keys(headers).sort()
  };
}

export function parseCurlCommand(curlText) {
  if (!curlText || !curlText.trim()) {
    throw new Error("Paste a browser Copy as cURL (bash) command first.");
  }

  const normalized = normalizeCurlText(curlText);
  const parsedTokens = parseShell(normalized).map(assertStringToken);

  if (parsedTokens[0] !== "curl") {
    throw new Error("The pasted text must start with curl.");
  }

  let urlText = "";
  let cookie = "";
  const headers = {};

  for (let index = 1; index < parsedTokens.length; index += 1) {
    const token = parsedTokens[index];

    if (token === "-H" || token === "--header") {
      const headerLine = parsedTokens[index + 1];
      if (!headerLine) {
        throw new Error(`Missing value for ${token}.`);
      }

      const parsedHeader = parseHeaderLine(headerLine);
      if (parsedHeader && HEADER_ALLOWLIST.has(parsedHeader.name)) {
        headers[parsedHeader.name] = parsedHeader.value;
      }

      index += 1;
      continue;
    }

    if (token === "-b" || token === "--cookie") {
      cookie = parsedTokens[index + 1] ?? "";
      index += 1;
      continue;
    }

    if (token === "-A" || token === "--user-agent") {
      headers["user-agent"] = parsedTokens[index + 1] ?? "";
      index += 1;
      continue;
    }

    if (token === "-e" || token === "--referer") {
      headers.referer = parsedTokens[index + 1] ?? "";
      index += 1;
      continue;
    }

    if (token === "--url") {
      urlText = parsedTokens[index + 1] ?? "";
      index += 1;
      continue;
    }

    if ((token.startsWith("http://") || token.startsWith("https://")) && !urlText) {
      urlText = token;
      continue;
    }

    if (FLAGS_WITH_VALUE.has(token)) {
      index += 1;
    }
  }

  if (!cookie && headers.cookie) {
    cookie = headers.cookie;
  }

  if (!urlText) {
    throw new Error("Could not find a request URL in the pasted cURL command.");
  }

  if (!cookie) {
    throw new Error("Could not find cookie data in the pasted cURL command.");
  }

  if (!headers["user-id"]) {
    throw new Error("Could not find a user-id header in the pasted cURL command.");
  }

  const requestUrl = new URL(urlText);
  const allowedHeaders = Object.fromEntries(
    Object.entries(headers).filter(([name]) => HEADER_ALLOWLIST.has(name))
  );
  allowedHeaders.cookie = cookie;

  const summary = buildSummary(requestUrl, allowedHeaders, cookie);

  return {
    sessionId: summary.sessionId,
    summary,
    requestConfig: {
      sessionId: summary.sessionId,
      requestUrl: requestUrl.toString(),
      headers: allowedHeaders,
      detectedOrderId: summary.currentOrderId
    }
  };
}

export function buildPagedUrl(requestUrl, orderId) {
  const url = new URL(requestUrl);
  url.searchParams.set("order_id", toCursorValue(orderId));
  return url.toString();
}
