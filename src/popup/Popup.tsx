import { useEffect, useState } from "preact/hooks";
import { ensureContentScript, isErr, send, type TabStatusResponse } from "../shared/messages";
import { formatTime } from "../shared/time";
import type { StatusCounts } from "../shared/types";
import type { YoloStatus } from "../shared/yolo";
import { YoloSearchEditor } from "./YoloSearch";

export function statusText(r: TabStatusResponse | null): string {
  const frames = Object.values(r?.status?.frames ?? {});
  if (!frames.length) return "Not a job form";
  if (frames.some((f) => f.running)) return "Working…";
  const err = frames.find((f) => f.error)?.error;
  if (err) return `Error: ${err}`;
  const c = frames.reduce<StatusCounts>(
    (a, f) => {
      for (const k of Object.keys(a) as (keyof StatusCounts)[]) a[k] += f.counts[k];
      return a;
    },
    { total: 0, filled: 0, aiMatched: 0, aiDrafted: 0, needsYou: 0, failed: 0, prefilled: 0, skipped: 0 },
  );
  if (!c.total) return "Not a job form";
  const need = c.needsYou + c.failed;
  return `Filled ${c.filled}/${c.total}${need ? ` · ${need} need you` : ""}`;
}

export function yoloText(y: YoloStatus): string {
  if (!y.enabled) return "Finds new jobs matching your searches and applies to them in the background.";
  const line = (parts: (string | undefined)[]) => parts.filter(Boolean).join(" · ");
  // Rendered with white-space: pre-line, so "\n" breaks the batch summary from the rest.
  return [
    line([
      y.running ? `Applying: ${y.running}` : y.nextCheckAt ? `Next batch ${formatTime(y.nextCheckAt)}` : "",
      y.preparedBatch
        ? `${y.appliedBatch} submitted · ${y.preparedBatch} prepared for review this batch`
        : `${y.appliedBatch}/${y.batchSize} applied this batch`,
    ]),
    line([
      y.pendingReviews ? `${y.pendingReviews} awaiting your review` : "",
      y.queueOnlyBatch ? "Queued jobs only this batch" : "",
      y.queued ? `${y.queued} queued${y.held ? ` (${y.held} held: other locations)` : ""}` : "",
      y.needsYou ? `${y.needsYou} need you` : "",
      y.paused,
    ]),
  ]
    .filter(Boolean)
    .join("\n");
}

/** The job-tabs run's progress, or what the button does. */
export function tabsText(y: YoloStatus): string {
  const left = (y.tabJobs ?? 0) + (y.tabRun ? 1 : 0);
  if (!left)
    return "Applies to each job posting open in this window, in its own tab, one at a time. Other tabs are left alone.";
  return [
    y.tabRun && y.running ? `Applying: ${y.running}` : "",
    `${left} job tab${left === 1 ? "" : "s"} left`,
    y.tabRun ? "" : y.paused,
  ]
    .filter(Boolean)
    .join(" · ");
}

const openOptions = (hash: string) =>
  void chrome.tabs.create({ url: chrome.runtime.getURL(`src/options/index.html#${hash}`) });

export function Popup() {
  const [tab, setTab] = useState<chrome.tabs.Tab | null>(null);
  const [info, setInfo] = useState<TabStatusResponse | null>(null);
  const [msg, setMsg] = useState("");
  const [yolo, setYolo] = useState<YoloStatus | null>(null);
  const [startingBatch, setStartingBatch] = useState<"discover" | "queue" | null>(null);
  const [batchError, setBatchError] = useState("");
  const [readingTabs, setReadingTabs] = useState(false);
  const [tabsError, setTabsError] = useState("");
  // Kept by the background: a popup closed mid-read shows the read when reopened.
  const reading = readingTabs || !!yolo?.tabsReading;
  const tabsRead = reading ? null : yolo?.tabsRead;
  const tabsResult = tabsRead && !("error" in tabsRead) ? tabsRead : null;
  const tabsFailure = tabsError || (tabsRead && "error" in tabsRead ? tabsRead.error : "");

  const host = (() => {
    try {
      return new URL(tab?.url ?? "").hostname;
    } catch {
      return "";
    }
  })();

  useEffect(() => {
    void chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => setTab(t ?? null));
    const loadYolo = () => void send({ type: "YOLO_STATUS" }).then(setYolo);
    loadYolo();
    // Watch key names only; the background supplies the popup's status without exposing raw settings or jobs.
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (
        (area === "local" && ["yolo", "yoloState", "yoloQueue", "applications"].some((key) => key in changes)) ||
        (area === "session" && "yoloTabsRead" in changes)
      )
        loadYolo();
    };
    chrome.storage.onChanged.addListener(changed);
    return () => chrome.storage.onChanged.removeListener(changed);
  }, []);

  const setYoloOn = async (enabled: boolean) => {
    setBatchError("");
    const r = await send({ type: "YOLO_SET", enabled });
    // Turning it on with no résumé for its upload mode is refused.
    setMsg(isErr(r) ? r.error.message : "");
    setYolo(await send({ type: "YOLO_STATUS" }));
  };

  const startBatch = async (queueOnly = false) => {
    if (startingBatch) return;
    setStartingBatch(queueOnly ? "queue" : "discover");
    setBatchError("");
    try {
      const r = await send(queueOnly ? { type: "YOLO_APPLY_QUEUED" } : { type: "YOLO_FORCE_BATCH" });
      if (isErr(r)) setBatchError(r.error.message);
      setYolo(await send({ type: "YOLO_STATUS" }));
    } catch {
      setBatchError("Couldn't start a batch. Please try again.");
    } finally {
      setStartingBatch(null);
    }
  };

  const applyTabs = async () => {
    if (reading || tab?.windowId === undefined) return;
    setReadingTabs(true);
    setTabsError("");
    try {
      // The background keeps the outcome (YOLO_STATUS tabsRead), so the read goes on if the popup closes.
      await send({ type: "YOLO_APPLY_TABS", windowId: tab.windowId });
      setYolo(await send({ type: "YOLO_STATUS" }));
    } catch {
      setTabsError("Couldn't read this window's tabs. Please try again.");
    } finally {
      setReadingTabs(false);
    }
  };

  const stopTabs = async (now: boolean) => {
    await send({ type: "YOLO_TABS_STOP", now });
    setYolo(await send({ type: "YOLO_STATUS" }));
  };

  useEffect(() => {
    if (tab?.id === undefined) return;
    const load = () => void send({ type: "TAB_STATUS", tabId: tab.id! }).then(setInfo);
    load();
    const t = setInterval(load, 1000);
    return () => clearInterval(t);
  }, [tab?.id]);

  const fill = async () => {
    if (tab?.id === undefined) return;
    try {
      const reachable = await ensureContentScript(tab.id);
      await chrome.tabs.sendMessage(tab.id, { type: "TRIGGER_FILL", force: true });
      setMsg(reachable ? "" : "Part of this page can't be filled until you reload it.");
    } catch {
      setMsg("This page can't be filled (reload it, or it's a browser page).");
    }
  };

  return (
    <div class="popup">
      <h1 class="brand">
        <a href="https://github.com/ExxML/AutoApply" target="_blank" rel="noreferrer">
          <img src="/icons/48.png" alt="" width={24} height={24} /> AutoApply
        </a>
      </h1>
      <div class="host">{host || "No page"}</div>
      <div class="status" role="status">
        {statusText(info)}
      </div>
      <button type="button" class="btn primary" onClick={() => void fill()} disabled={!host}>
        Fill this page
      </button>
      {msg && <p class="err">{msg}</p>}
      <div class="meta">
        {info?.ready ? "Ready" : "Setup needed"} · Model: {info?.model ?? "none"}
        {info?.provider !== "claude" && ` · ${info?.keysTotal ?? 0} keys · ${info?.keysHealthy ?? 0} healthy`}
      </div>
      {yolo && (
        <button
          type="button"
          // Nothing to search yet: the card leads to setup instead of acting as a switch.
          role={yolo.searches || yolo.enabled ? "switch" : undefined}
          aria-checked={yolo.searches || yolo.enabled ? yolo.enabled : undefined}
          aria-labelledby="yolo-label"
          aria-describedby="yolo-help"
          class={`yolo${yolo.enabled ? " on" : ""}`}
          onClick={() => void (yolo.searches || yolo.enabled ? setYoloOn(!yolo.enabled) : openOptions("/yolo"))}
        >
          <span class="yolo-head">
            <span id="yolo-label">YOLO Mode</span>
            <span class={`btn small${yolo.enabled ? " primary" : ""}`}>{yolo.enabled ? "On" : "Off"}</span>
          </span>
          <span id="yolo-help" class="help">
            {yolo.searches ? yoloText(yolo) : "Add a job search query to turn it on"}
          </span>
          {yolo.warnings.map((w) => (
            <span class="help err" role="alert">
              {w}
            </span>
          ))}
        </button>
      )}
      {yolo?.search && (
        <YoloSearchEditor search={yolo.search} onSaved={() => void send({ type: "YOLO_STATUS" }).then(setYolo)} />
      )}
      {yolo?.enabled && !!yolo.sourceProblems && (
        <p class="help err">
          {yolo.sourceProblems} source{yolo.sourceProblems === 1 ? "" : "s"} had problems at the last check.{" "}
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault();
              openOptions("/applications");
            }}
          >
            See report
          </a>
        </p>
      )}
      {yolo && yolo.searches > 0 && (yolo.enabled || yolo.queued > 0) && (
        <div class="yolo-actions">
          {yolo.enabled && (
            <>
              <button
                type="button"
                class="btn"
                onClick={() => void startBatch()}
                disabled={!!startingBatch}
                aria-describedby="force-batch-help"
                aria-busy={startingBatch === "discover"}
              >
                {startingBatch === "discover" ? "Starting batch…" : "Force start batch"}
              </button>
              <p id="force-batch-help" class="help">
                Starts a new batch now and resets the next batch timer.
              </p>
            </>
          )}
          <button
            type="button"
            class="btn"
            onClick={() => void startBatch(true)}
            disabled={!!startingBatch || !yolo.queued || !yolo.batchSize}
            aria-describedby="queued-batch-help"
            aria-busy={startingBatch === "queue"}
          >
            {startingBatch === "queue" ? "Starting batch…" : "Apply queued jobs"}
          </button>
          <p id="queued-batch-help" class="help">
            {!yolo.batchSize
              ? "Set Applications per batch above 0 in Settings → YOLO mode."
              : "Uses only queued jobs for this batch. Turns YOLO on and resets the timer; scheduled batches still find new jobs."}
          </p>
          {batchError && (
            <p class="err" role="alert">
              {batchError}
            </p>
          )}
        </div>
      )}
      {yolo && (
        <div class="yolo-actions">
          <button
            type="button"
            class="btn"
            onClick={() => void applyTabs()}
            disabled={reading || tab?.windowId === undefined}
            aria-describedby="tabs-help"
            aria-busy={reading}
          >
            {reading ? "Reading tabs…" : "YOLO apply to job tabs"}
          </button>
          {(!!yolo.tabJobs || yolo.tabRun) && (
            <div class="tabs-row" role="group" aria-label="Stop applying to job tabs">
              <button type="button" class="btn danger" onClick={() => void stopTabs(true)}>
                Stop now
              </button>
              {/* Only while a tab is being applied to with more after it: otherwise both stop the same way. */}
              {yolo.tabRun && !!yolo.tabJobs && (
                <button type="button" class="btn" onClick={() => void stopTabs(false)}>
                  Stop after this tab
                </button>
              )}
            </div>
          )}
          <p id="tabs-help" class="help" role="status">
            {tabsText(yolo)}
          </p>
          {tabsResult && (
            <div class="help" role="status">
              <p>
                {[
                  tabsResult.added
                    ? `Applying to ${tabsResult.added} job tab${tabsResult.added === 1 ? "" : "s"}.`
                    : "No new job tabs to apply to.",
                  tabsResult.others
                    ? `${tabsResult.others} other tab${tabsResult.others === 1 ? " isn't a job posting" : "s aren't job postings"}.`
                    : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
              </p>
              {!!tabsResult.skipped.length && (
                <ul class="tabs-skipped">
                  {tabsResult.skipped.map((s) => (
                    <li>
                      <span class="tab-name">{s.label}</span>: {s.reason}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {tabsFailure && (
            <p class="err" role="alert">
              {tabsFailure}
            </p>
          )}
        </div>
      )}
      <div class="links">
        <a
          href="#"
          onClick={(e) => {
            e.preventDefault();
            openOptions("/profile/personal");
          }}
        >
          Edit profile
        </a>
        <a
          href="#"
          onClick={(e) => {
            e.preventDefault();
            openOptions("/applications");
          }}
        >
          Applications
        </a>
        <a
          href="#"
          onClick={(e) => {
            e.preventDefault();
            void chrome.runtime.openOptionsPage();
          }}
        >
          Settings
        </a>
      </div>
    </div>
  );
}
