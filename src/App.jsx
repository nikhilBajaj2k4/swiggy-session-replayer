import { startTransition, useEffect, useState } from "react";

const prettyDate = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeStyle: "short"
});

const orderDateTime = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeStyle: "medium"
});

const monthLabel = new Intl.DateTimeFormat("en-IN", {
  month: "long",
  year: "numeric"
});

function formatDate(value) {
  if (!value) {
    return "—";
  }

  return prettyDate.format(new Date(value));
}

function parseOrderDate(value) {
  if (!value) {
    return null;
  }

  const isoLike = value.includes("T") ? value : value.replace(" ", "T");
  const parsed = new Date(isoLike);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatOrderDateTime(value, fallback = "") {
  const parsed = parseOrderDate(value);
  if (!parsed) {
    return fallback || "—";
  }

  return orderDateTime.format(parsed);
}

function formatCurrency(value) {
  if (value === undefined || value === null || value === "") {
    return "—";
  }

  const numeric = Number(value);
  if (Number.isNaN(numeric)) {
    return String(value);
  }

  return `Rs ${numeric.toFixed(2)}`;
}

function formatMonthLabel(value) {
  if (!value) {
    return "—";
  }

  const parsed = new Date(`${value}-01T00:00:00`);
  return Number.isNaN(parsed.getTime()) ? value : monthLabel.format(parsed);
}

function describeCursor(value) {
  return value ? value : "first page";
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: {
      "content-type": "application/json",
      ...(options.headers ?? {})
    },
    ...options
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || `Request failed with ${response.status}`);
  }

  return payload;
}

function StatusPill({ status }) {
  const labels = {
    running: "Running",
    paused: "Paused",
    completed: "Done"
  };

  return <span className={`status-pill status-${status}`}>{labels[status] || "Idle"}</span>;
}

function EmptyState({ title, detail }) {
  return (
    <div className="empty-state">
      <h3>{title}</h3>
      <p>{detail}</p>
    </div>
  );
}

export default function App() {
  const [activeView, setActiveView] = useState("collector");
  const [curlText, setCurlText] = useState("");
  const [session, setSession] = useState(null);
  const [runs, setRuns] = useState([]);
  const [orderDatabase, setOrderDatabase] = useState(null);
  const [selectedRunId, setSelectedRunId] = useState("");
  const [selectedRun, setSelectedRun] = useState(null);
  const [selectedStep, setSelectedStep] = useState(null);
  const [stepView, setStepView] = useState("pretty");
  const [orderIdOverride, setOrderIdOverride] = useState("");
  const [banner, setBanner] = useState({ type: "", message: "" });
  const [busyAction, setBusyAction] = useState("");
  const [orderSearch, setOrderSearch] = useState("");

  function getSelectedStepText() {
    if (!selectedStep) {
      return "";
    }

    if (stepView === "raw") {
      return selectedStep.rawText;
    }

    if (selectedStep.prettyJson) {
      return `${JSON.stringify(selectedStep.prettyJson, null, 2)}\n`;
    }

    return selectedStep.rawText;
  }

  async function loadRuns(preferredRunId = "") {
    const payload = await api("/api/runs");
    startTransition(() => {
      setRuns(payload.runs);
      setOrderDatabase(payload.orderDatabase ?? null);
      if (!selectedRunId && payload.runs[0]) {
        setSelectedRunId(payload.runs[0].runId);
      }

      if (preferredRunId) {
        setSelectedRunId(preferredRunId);
      }
    });
  }

  async function loadRun(runId) {
    if (!runId) {
      setSelectedRun(null);
      setSelectedStep(null);
      return;
    }

    const payload = await api(`/api/runs/${runId}`);
    startTransition(() => {
      setSelectedRun(payload.run);
    });
  }

  async function loadStep(runId, stepIndex) {
    const payload = await api(`/api/runs/${runId}/steps/${stepIndex}`);
    startTransition(() => {
      setSelectedStep(payload);
    });
  }

  useEffect(() => {
    loadRuns().catch((error) => {
      setBanner({ type: "error", message: error.message });
    });
  }, []);

  useEffect(() => {
    loadRun(selectedRunId).catch((error) => {
      setBanner({ type: "error", message: error.message });
    });
  }, [selectedRunId]);

  const hasRunningRun =
    runs.some((run) => run.status === "running") || selectedRun?.status === "running";

  useEffect(() => {
    if (!hasRunningRun) {
      return undefined;
    }

    const intervalId = setInterval(() => {
      loadRuns(selectedRunId).catch(() => {});
      if (selectedRunId) {
        loadRun(selectedRunId).catch(() => {});
      }
    }, 2000);

    return () => clearInterval(intervalId);
  }, [hasRunningRun, selectedRunId]);

  async function handleParseSession() {
    setBusyAction("parse");
    try {
      const payload = await api("/api/session/parse-curl", {
        method: "POST",
        body: JSON.stringify({ curlText })
      });
      setSession(payload);
      setBanner({ type: "success", message: "cURL pasted successfully. You can start collecting orders now." });
    } catch (error) {
      setBanner({ type: "error", message: error.message });
    } finally {
      setBusyAction("");
    }
  }

  async function handleStartRun() {
    if (!session?.sessionId) {
      setBanner({ type: "error", message: "Parse the cURL first." });
      return;
    }

    setBusyAction("start");
    try {
      const payload = await api("/api/runs", {
        method: "POST",
        body: JSON.stringify({
          sessionId: session.sessionId,
          startOrderId: orderIdOverride
        })
      });
      await loadRuns(payload.run.runId);
      await loadRun(payload.run.runId);
      setSelectedStep(null);
      setOrderIdOverride("");
      setBanner({ type: "success", message: "Collection started. The app waits 2 seconds between calls." });
    } catch (error) {
      setBanner({ type: "error", message: error.message });
    } finally {
      setBusyAction("");
    }
  }

  async function handlePauseRun() {
    if (!selectedRun) {
      return;
    }

    setBusyAction("pause");
    try {
      const payload = await api(`/api/runs/${selectedRun.runId}/pause`, {
        method: "POST",
        body: JSON.stringify({})
      });
      await loadRuns(payload.run.runId);
      await loadRun(payload.run.runId);
      setBanner({ type: "success", message: "Collection paused." });
    } catch (error) {
      setBanner({ type: "error", message: error.message });
    } finally {
      setBusyAction("");
    }
  }

  async function handleRefreshSession() {
    if (!selectedRun) {
      setBanner({ type: "error", message: "Select a run first." });
      return;
    }

    setBusyAction("refresh");
    try {
      const payload = await api(`/api/runs/${selectedRun.runId}/refresh-session`, {
        method: "POST",
        body: JSON.stringify({ curlText })
      });
      setSession({
        sessionId: payload.sessionId,
        summary: payload.summary
      });
      await loadRuns(selectedRun.runId);
      await loadRun(selectedRun.runId);
      setBanner({ type: "success", message: "Session refreshed from the new cURL." });
    } catch (error) {
      setBanner({ type: "error", message: error.message });
    } finally {
      setBusyAction("");
    }
  }

  async function handleResumeRun() {
    if (!selectedRun) {
      setBanner({ type: "error", message: "Select a run first." });
      return;
    }

    setBusyAction("resume");
    try {
      const payload = await api(`/api/runs/${selectedRun.runId}/resume`, {
        method: "POST",
        body: JSON.stringify({ manualCursor: orderIdOverride })
      });
      await loadRuns(payload.run.runId);
      await loadRun(payload.run.runId);
      setBanner({ type: "success", message: "Collection resumed." });
    } catch (error) {
      setBanner({ type: "error", message: error.message });
    } finally {
      setBusyAction("");
    }
  }

  async function handleRunUsingSavedNextId() {
    if (!selectedRun?.savedNextOrderId) {
      setBanner({ type: "error", message: "No saved next order ID is available yet." });
      return;
    }

    setBusyAction("resume-saved");
    try {
      const payload = await api(`/api/runs/${selectedRun.runId}/resume`, {
        method: "POST",
        body: JSON.stringify({ manualCursor: selectedRun.savedNextOrderId })
      });
      await loadRuns(payload.run.runId);
      await loadRun(payload.run.runId);
      setBanner({
        type: "success",
        message: `Collection resumed from saved next order ID ${selectedRun.savedNextOrderId}.`
      });
    } catch (error) {
      setBanner({ type: "error", message: error.message });
    } finally {
      setBusyAction("");
    }
  }

  const canStart = Boolean(session?.sessionId) && busyAction !== "start";
  const canPause = selectedRun?.status === "running" && busyAction !== "pause";
  const canResume =
    Boolean(selectedRun) && selectedRun.status !== "running" && !busyAction.startsWith("resume");
  const canRefresh = Boolean(selectedRun) && busyAction !== "refresh";
  const canRunSavedNextId = Boolean(selectedRun?.savedNextOrderId) && canResume;

  const filteredRows = (orderDatabase?.rows ?? []).filter((row) => {
    if (!orderSearch.trim()) {
      return true;
    }

    const needle = orderSearch.toLowerCase();
    return [
      row.orderId,
      row.restaurantName,
      row.orderStatus,
      row.orderTime,
      row.paymentMethod,
      row.items
    ]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(needle));
  });

  const recentOrders = filteredRows
    .slice()
    .sort((left, right) => {
      const leftDate = parseOrderDate(left.orderTime) ?? new Date(left.savedAt);
      const rightDate = parseOrderDate(right.orderTime) ?? new Date(right.savedAt);
      return rightDate.getTime() - leftDate.getTime();
    });

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <p className="eyebrow">Local order collector</p>
          <h1>Swiggy Session Runner</h1>
        </div>
        <div className="topbar-meta">
          <div>
            <span>Current collection</span>
            <strong>{selectedRunId || "none yet"}</strong>
          </div>
          <div>
            <span>Status</span>
            <StatusPill status={selectedRun?.status} />
          </div>
        </div>
      </header>

      <nav className="view-switcher">
        <button
          type="button"
          className={activeView === "collector" ? "active" : ""}
          onClick={() => setActiveView("collector")}
        >
          Collection Control
        </button>
        <button
          type="button"
          className={activeView === "orders" ? "active" : ""}
          onClick={() => setActiveView("orders")}
        >
          Saved Orders
        </button>
      </nav>

      {banner.message ? <div className={`banner banner-${banner.type}`}>{banner.message}</div> : null}

      <section className="database-strip">
        <div className="database-card">
          <span>Saved orders</span>
          <strong>{orderDatabase?.totalOrders ?? 0}</strong>
        </div>
        <div className="database-card">
          <span>Total amount of saved orders</span>
          <strong>{formatCurrency(orderDatabase?.totalAmount)}</strong>
          <small className="card-note">Sum of every saved order total</small>
        </div>
        <div className="database-card">
          <span>Saved pages</span>
          <strong>{orderDatabase?.totalPages ?? 0}</strong>
        </div>
        <div className="database-card">
          <span>Database file</span>
          <strong>{orderDatabase?.path || "data/order-database.json"}</strong>
        </div>
        <div className="database-card">
          <span>CSV file</span>
          <strong>{orderDatabase?.csvPath || "data/order-database.csv"}</strong>
        </div>
        <div className="database-card">
          <span>Last saved</span>
          <strong>{formatDate(orderDatabase?.updatedAt)}</strong>
        </div>
      </section>

      {activeView === "collector" ? (
        <main className="workspace">
          <section className="control-column">
            <div className="panel panel-hero">
              <div className="panel-header">
                <div>
                  <p className="section-kicker">Step 1</p>
                  <h2>Paste your full cURL</h2>
                </div>
                <button className="ghost-button" onClick={() => setCurlText("")} type="button">
                  Clear
                </button>
              </div>
              <textarea
                className="curl-input"
                value={curlText}
                onChange={(event) => setCurlText(event.target.value)}
                placeholder="Paste Copy as cURL (bash) here from your browser."
              />
              <div className="action-row">
                <button className="primary-button" onClick={handleParseSession} disabled={busyAction === "parse"}>
                  {busyAction === "parse" ? "Reading..." : "Read cURL"}
                </button>
                <button className="secondary-button" onClick={handleRefreshSession} disabled={!canRefresh}>
                  Replace Session With New cURL
                </button>
              </div>
            </div>

            <div className="panel">
              <div className="panel-header compact-header">
                <div>
                  <p className="section-kicker">What was found</p>
                  <h2>Session details</h2>
                </div>
                {session?.summary ? <span className="muted-label">not saved to disk</span> : null}
              </div>
              {session?.summary ? (
                <dl className="summary-grid">
                  <div>
                    <dt>API page</dt>
                    <dd>{session.summary.endpointUrl}</dd>
                  </div>
                  <div>
                    <dt>Order ID inside pasted cURL</dt>
                    <dd>{describeCursor(session.summary.currentOrderId)}</dd>
                  </div>
                  <div>
                    <dt>User ID</dt>
                    <dd>{session.summary.userId}</dd>
                  </div>
                  <div>
                    <dt>Cookie found</dt>
                    <dd>{session.summary.cookieDetected ? "Yes" : "No"}</dd>
                  </div>
                  <div>
                    <dt>Cookie entries</dt>
                    <dd>{session.summary.cookieEntryCount}</dd>
                  </div>
                  <div>
                    <dt>Needed request fields</dt>
                    <dd>{session.summary.recognizedHeaders.join(", ")}</dd>
                  </div>
                </dl>
              ) : (
                <EmptyState
                  title="No cURL read yet"
                  detail="Paste a browser cURL first. The app only keeps the needed request data in memory."
                />
              )}
            </div>

            <div className="panel">
              <div className="panel-header compact-header">
                <div>
                  <p className="section-kicker">Step 2</p>
                  <h2>Start or continue collecting</h2>
                </div>
              </div>
              <div className="field-stack">
                <label>
                  <span>Order ID override</span>
                  <input
                    value={orderIdOverride}
                    onChange={(event) => setOrderIdOverride(event.target.value)}
                    placeholder={
                      selectedRun?.savedNextOrderId
                        ? `Leave blank to use saved next order ID: ${selectedRun.savedNextOrderId}`
                        : "Leave blank to start from the first page"
                    }
                  />
                </label>
              </div>
              <div className="action-grid">
                <button className="primary-button" onClick={handleStartRun} disabled={!canStart}>
                  {busyAction === "start" ? "Starting..." : "Start New Collection"}
                </button>
                <button className="secondary-button" onClick={handlePauseRun} disabled={!canPause}>
                  Pause
                </button>
                <button className="secondary-button" onClick={handleResumeRun} disabled={!canResume}>
                  {busyAction === "resume" ? "Continuing..." : "Continue Selected Collection"}
                </button>
                <button
                  className="secondary-button"
                  onClick={handleRunUsingSavedNextId}
                  disabled={!canRunSavedNextId}
                >
                  {busyAction === "resume-saved" ? "Continuing..." : "Continue Using Saved Next Order ID"}
                </button>
              </div>
              <p className="helper-text">
                The app waits 2 seconds between calls and keeps updating the next order ID after every successful page.
              </p>
            </div>
          </section>

          <section className="runs-column">
            <div className="panel sticky-panel">
              <div className="panel-header">
                <div>
                  <p className="section-kicker">Saved collections</p>
                  <h2>Pick one to continue</h2>
                </div>
                <button className="ghost-button" onClick={() => loadRuns(selectedRunId)} type="button">
                  Refresh
                </button>
              </div>
              {runs.length ? (
                <div className="run-list">
                  {runs.map((run) => (
                    <button
                      key={run.runId}
                      type="button"
                      className={`run-card ${selectedRunId === run.runId ? "selected" : ""}`}
                      onClick={() => {
                        setSelectedRunId(run.runId);
                        setSelectedStep(null);
                      }}
                    >
                      <div className="run-card-row">
                        <strong>{run.runId}</strong>
                        <StatusPill status={run.status} />
                      </div>
                      <div className="run-card-grid">
                        <span>saved pages {run.stepCount}</span>
                        <span>next order ID {describeCursor(run.savedNextOrderId || run.nextCursor)}</span>
                        <span>saved orders {run.savedOrderRecords}</span>
                        <span>{formatDate(run.updatedAt)}</span>
                      </div>
                    </button>
                  ))}
                </div>
              ) : (
                <EmptyState
                  title="No collections saved yet"
                  detail="Start collecting after pasting a valid cURL. Every API page will be saved."
                />
              )}
            </div>
          </section>

          <section className="detail-column">
            <div className="panel detail-panel">
              <div className="panel-header">
                <div>
                  <p className="section-kicker">Selected collection</p>
                  <h2>{selectedRun?.runId || "Choose a collection"}</h2>
                </div>
                {selectedRun ? <StatusPill status={selectedRun.status} /> : null}
              </div>

              {selectedRun ? (
                <>
                  <div className="run-stats">
                    <div>
                      <span>Started at</span>
                      <strong>{formatDate(selectedRun.startedAt)}</strong>
                    </div>
                    <div>
                      <span>Last update</span>
                      <strong>{formatDate(selectedRun.updatedAt)}</strong>
                    </div>
                    <div>
                      <span>Next order ID</span>
                      <strong>{describeCursor(selectedRun.savedNextOrderId || selectedRun.nextCursor)}</strong>
                    </div>
                    <div>
                      <span>Saved pages</span>
                      <strong>{selectedRun.stepCount}</strong>
                    </div>
                    <div>
                      <span>Orders in database</span>
                      <strong>{selectedRun.savedOrderRecords}</strong>
                    </div>
                    <div>
                      <span>Resume from</span>
                      <strong>{describeCursor(selectedRun.resumeCursor || selectedRun.savedNextOrderId)}</strong>
                    </div>
                  </div>

                  {selectedRun.pausedReason ? <p className="warning-block">{selectedRun.pausedReason}</p> : null}

                  <div className="timeline-header">
                    <h3>Saved API pages</h3>
                    <span>{selectedRun.stepCount} pages</span>
                  </div>

                  <div className="timeline">
                    {selectedRun.steps.map((step) => (
                      <button
                        key={`${step.stepIndex}-${step.attempt}`}
                        type="button"
                        className={`step-row ${
                          selectedStep?.step?.stepIndex === step.stepIndex ? "selected" : ""
                        }`}
                        onClick={() => loadStep(selectedRun.runId, step.stepIndex)}
                      >
                        <div className="step-row-main">
                          <strong>Page {step.stepIndex}</strong>
                          <span>{step.result}</span>
                        </div>
                        <div className="step-row-meta">
                          <span>started from {describeCursor(step.requestedCursor)}</span>
                          <span>orders found {step.orderCount}</span>
                          <span>try {step.attempt}</span>
                          <span>{formatDate(step.savedAt)}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <EmptyState
                  title="No collection selected"
                  detail="Choose one saved collection to see its next order ID, progress, and saved API pages."
                />
              )}
            </div>

            <div className="panel json-panel">
              <div className="panel-header">
                <div>
                  <p className="section-kicker">Page details</p>
                  <h2>{selectedStep?.step ? `Page ${selectedStep.step.stepIndex}` : "Saved response"}</h2>
                </div>
                <div className="segmented-control">
                  <button
                    type="button"
                    className={stepView === "pretty" ? "active" : ""}
                    onClick={() => setStepView("pretty")}
                  >
                    Pretty
                  </button>
                  <button
                    type="button"
                    className={stepView === "raw" ? "active" : ""}
                    onClick={() => setStepView("raw")}
                  >
                    Raw
                  </button>
                </div>
              </div>
              {selectedStep?.step ? (
                <>
                  <div className="step-summary-row">
                    <span>HTTP {selectedStep.step.httpStatus || "n/a"}</span>
                    <span>app status {selectedStep.step.statusCode ?? "n/a"}</span>
                    <span>first order ID {describeCursor(selectedStep.step.firstOrderId)}</span>
                    <span>next order ID {describeCursor(selectedStep.step.lastOrderId)}</span>
                  </div>
                  <pre className="json-viewer">{getSelectedStepText()}</pre>
                </>
              ) : (
                <EmptyState
                  title="No saved page selected"
                  detail="Pick a saved API page to inspect the JSON that was stored for it."
                />
              )}
            </div>
          </section>
        </main>
      ) : (
        <main className="orders-page">
          <section className="orders-hero">
            <div className="panel">
              <div className="panel-header">
                <div>
                  <p className="section-kicker">Saved orders</p>
                  <h2>Readable order history</h2>
                </div>
                <div className="table-tools">
                  <input
                    className="table-search"
                    value={orderSearch}
                    onChange={(event) => setOrderSearch(event.target.value)}
                    placeholder="Search order ID, restaurant, item..."
                  />
                </div>
              </div>
              <div className="orders-hero-stats">
                <div>
                  <span>Orders shown</span>
                  <strong>{recentOrders.length}</strong>
                </div>
                <div>
                  <span>Total amount of saved orders</span>
                  <strong>{formatCurrency(orderDatabase?.totalAmount)}</strong>
                </div>
                <div>
                  <span>Average order value</span>
                  <strong>{formatCurrency(orderDatabase?.averageAmount)}</strong>
                </div>
                <div>
                  <span>Total saved orders</span>
                  <strong>{orderDatabase?.totalOrders ?? 0}</strong>
                </div>
                <div>
                  <span>Lowest / highest order</span>
                  <strong>
                    {formatCurrency(orderDatabase?.minAmount)} / {formatCurrency(orderDatabase?.maxAmount)}
                  </strong>
                </div>
              </div>
            </div>
          </section>

          <section className="panel table-panel full-width-panel">
            {orderDatabase?.rows?.length ? (
              <>
                <div className="table-summary">
                  <span>Showing {recentOrders.length} of {orderDatabase.rows.length} orders</span>
                  <span>Last update {formatDate(orderDatabase.updatedAt)}</span>
                </div>
                {orderDatabase?.monthlyTotals?.length ? (
                  <div className="monthly-strip">
                    {orderDatabase.monthlyTotals.map((entry) => (
                      <div key={entry.month} className="monthly-card">
                        <span>{formatMonthLabel(entry.month)}</span>
                        <strong>{formatCurrency(entry.total)}</strong>
                      </div>
                    ))}
                  </div>
                ) : null}
                <div className="orders-table-wrap">
                  <table className="orders-table readable-table">
                    <thead>
                      <tr>
                        <th>When</th>
                        <th>Restaurant</th>
                        <th>Items</th>
                        <th>Total</th>
                        <th>Status</th>
                        <th>Payment</th>
                        <th>Order ID</th>
                        <th>Next Order ID</th>
                      </tr>
                    </thead>
                    <tbody>
                      {recentOrders.map((row) => (
                        <tr key={`${row.runId}-${row.stepIndex}-${row.orderId}`}>
                          <td className="date-cell">
                            <strong>{formatOrderDateTime(row.orderTime, formatDate(row.savedAt))}</strong>
                            <div className="table-subtext">Saved {formatDate(row.savedAt)}</div>
                          </td>
                          <td>
                            <strong>{row.restaurantName || "—"}</strong>
                            <div className="table-subtext">{row.area || "Area not available"}</div>
                          </td>
                          <td className="items-cell">{row.items || "—"}</td>
                          <td>{formatCurrency(row.orderTotal)}</td>
                          <td>{row.orderStatus || "—"}</td>
                          <td>{row.paymentMethod || "—"}</td>
                          <td className="mono-cell">{row.orderId}</td>
                          <td className="mono-cell">{row.nextOrderId || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <EmptyState
                title="No saved orders yet"
                detail="Once API pages are collected, the saved orders will appear here in a cleaner report view and in the CSV file."
              />
            )}
          </section>
        </main>
      )}
    </div>
  );
}
