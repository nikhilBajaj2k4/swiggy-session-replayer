import test from "node:test";
import assert from "node:assert/strict";
import { analyzeStep, buildOrderDatabaseWrite } from "../server/runner.js";
import { buildPagedUrl, parseCurlCommand } from "../server/curl.js";

const sampleCurl = String.raw`curl 'https://www.swiggy.com/dapi/order/all?order_id=234818499760104' \
  -H '__fetch_req__: true' \
  -H 'accept: */*' \
  -H 'content-type: application/json' \
  -b '_device_id=abc; _sid=def; tid=ghi' \
  -H 'platform: dweb' \
  -H 'referer: https://www.swiggy.com/my-account' \
  -H 'user-agent: Mozilla/5.0' \
  -H 'user-id: 26768946'`;

test("parseCurlCommand extracts the request config from a multiline browser cURL", () => {
  const parsed = parseCurlCommand(sampleCurl);

  assert.equal(parsed.summary.currentOrderId, "234818499760104");
  assert.equal(parsed.summary.userId, "26768946");
  assert.equal(parsed.requestConfig.headers.cookie, "_device_id=abc; _sid=def; tid=ghi");
  assert.equal(parsed.requestConfig.headers.platform, "dweb");
  assert.ok(parsed.summary.recognizedHeaders.includes("cookie"));
});

test("parseCurlCommand also supports single-line browser cURL", () => {
  const parsed = parseCurlCommand(sampleCurl.replace(/\\\n\s*/g, " "));
  assert.equal(parsed.requestConfig.requestUrl, "https://www.swiggy.com/dapi/order/all?order_id=234818499760104");
});

test("parseCurlCommand rejects missing cookie data", () => {
  assert.throws(
    () =>
      parseCurlCommand(
        "curl 'https://www.swiggy.com/dapi/order/all?order_id=' -H 'user-id: 26768946'"
      ),
    /cookie data/
  );
});

test("buildPagedUrl preserves the base URL and replaces order_id", () => {
  const pagedUrl = buildPagedUrl("https://www.swiggy.com/dapi/order/all?order_id=old&foo=bar", "12345");
  assert.equal(pagedUrl, "https://www.swiggy.com/dapi/order/all?order_id=12345&foo=bar");
});

test("analyzeStep marks a page as success and uses the last order id as the next cursor", () => {
  const analysis = analyzeStep({
    rawText: JSON.stringify({
      statusCode: 0,
      data: {
        orders: [{ order_id: 20 }, { order_id: 10 }]
      }
    }),
    httpStatus: 200,
    requestedCursor: ""
  });

  assert.equal(analysis.result, "success");
  assert.equal(analysis.firstOrderId, "20");
  assert.equal(analysis.lastOrderId, "10");
});

test("analyzeStep treats first-page cursor reuse failures as failed attempts", () => {
  const analysis = analyzeStep({
    rawText: JSON.stringify({
      statusCode: 1,
      statusMessage: "Oops!! Something went wrong"
    }),
    httpStatus: 200,
    requestedCursor: "234485965343125"
  });

  assert.equal(analysis.result, "failed");
  assert.match(analysis.errorMessage, /Something went wrong/);
});

test("buildOrderDatabaseWrite prepares page and order records for the local database file", () => {
  const analyzed = analyzeStep({
    rawText: JSON.stringify({
      statusCode: 0,
      data: {
        orders: [
          { order_id: 22, restaurant_name: "A" },
          { order_id: 11, restaurant_name: "B" }
        ]
      }
    }),
    httpStatus: 200,
    requestedCursor: "55"
  });

  const write = buildOrderDatabaseWrite({
    runId: "run_1",
    step: {
      stepIndex: 3,
      attempt: 1,
      requestedCursor: "55",
      savedAt: "2026-04-26T00:00:00.000Z",
      fileName: "step-0003-attempt-1.json",
      orderCount: 2
    },
    analyzed
  });

  assert.equal(write.pageEntry.nextOrderId, "11");
  assert.deepEqual(write.pageEntry.orderIds, ["22", "11"]);
  assert.equal(write.orders.length, 2);
  assert.equal(write.orders[1].orderId, "11");
  assert.equal(write.orders[1].data.restaurant_name, "B");
});
