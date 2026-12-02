// Client REPLAY + ANALYSIS UI controller slice. Owns the whole offline replay experience:
// persisting saved replays to localStorage, describing/saving the just-finished game, the
// snapshot player board, the deterministic eval bar + post-game moments analysis, playback
// stepping, share-string copy/import, the replay list modal, and the analysis-for-pending
// entry point. All DOM is built with createElement + textContent + addEventListener only
// (SAST: no innerHTML/inline handlers) — the moved code is byte-identical to app.js except
// each function gains a single leading `const { ... } = host;` destructuring line.
//
// Following the board-paint.js / board-render.js / net-client.js precedent, every peer
// callback / ref / constant / pure import the slice needs from app.js is injected once at
// boot through a single module-scoped `host` handle via bindReplayControllerContext(). The
// two module-scope vars shared with app.js are threaded through getter/setter callbacks so
// both sides always observe the same value:
//   - storedReplaysCache (read + reassigned here; app.js keeps the `let` declaration so the
//     initial load owns it) -> getStoredReplays() / setStoredReplays(next).
//   - pendingReplayToSave (set by app.js's finish hook, read in renderStatus and here) ->
//     getPendingReplay(); saving marks it saved with markPendingReplaySaved().
// `replayPreviousFocus` and `activeReplayPlayback` are purely internal to the slice, so their
// declarations live here. The event-listener registrations moved with the slice into the
// exported wireReplayControllerEvents(), which app.js calls once right after the bind.

let host = null;

export function bindReplayControllerContext(context) {
  host = context;
}

let replayPreviousFocus = null;
// The replay currently loaded into the player: { snapshots, index, record } or null.
let activeReplayPlayback = null;

function persistStoredReplays() {
  const { safeLocalStorage, STORAGE_KEYS, getStoredReplays } = host;
  try {
    safeLocalStorage.set(
      STORAGE_KEYS.replays,
      JSON.stringify(
        getStoredReplays().map((entry) => ({
          id: entry.id,
          savedAt: entry.savedAt,
          label: entry.label,
          record: entry.record,
        }))
      )
    );
  } catch {
    // ignore: a denied/full storage simply won't persist this replay
  }
}

export function describeReplayRecord(record) {
  const { statsDifficultyLabel, t } = host;
  const winnerLabel =
    record.winner === "A" ? t("replay.record.rubyWin") : record.winner === "B" ? t("replay.record.cobaltWin") : t("replay.record.draw");
  const modeLabel = record.tutorial
    ? t("replay.record.tutorial")
    : record.daily
      ? t("replay.record.daily", { n: record.daily.number })
      : t("replay.record.solo", { difficulty: statsDifficultyLabel(record.difficulty) });
  return `${modeLabel} · ${winnerLabel} · ${t("replay.record.moves", { n: record.moves.length })}`;
}

// Saved entries persist the label they were saved with (in that session's language), so the
// list re-describes the record in the active locale and keeps the stored label as a fallback.
function replayEntryLabel(entry) {
  try {
    if (entry.record) return describeReplayRecord(entry.record);
  } catch {
    // fall through to the stored label
  }
  return entry.label || "";
}

export function savePendingReplay() {
  const {
    getPendingReplay,
    markPendingReplaySaved,
    getStoredReplays,
    setStoredReplays,
    MAX_STORED_REPLAYS,
    refs,
    setFlashMessage,
    announcePolite,
    playSound,
    render,
    t,
  } = host;
  const pendingReplayToSave = getPendingReplay();
  if (!pendingReplayToSave) {
    setFlashMessage(t("replay.nothingToSave"));
    render();
    return;
  }
  const savedAt = new Date().toISOString();
  const entry = {
    id: `${pendingReplayToSave.seed}-${savedAt}`,
    savedAt,
    label: describeReplayRecord(pendingReplayToSave),
    record: pendingReplayToSave,
  };
  // Newest first, de-duplicated by seed+finishedAt so re-clicking save is idempotent.
  setStoredReplays(
    [entry, ...getStoredReplays().filter((existing) => existing.id !== entry.id)].slice(0, MAX_STORED_REPLAYS)
  );
  persistStoredReplays();
  // The record stays pending: 분석 보기 still opens it. Only the save button goes away, and
  // focus moves to the analysis button instead of falling to <body>.
  markPendingReplaySaved();
  setFlashMessage(t("replay.savedFlash"));
  announcePolite(t("replay.saved"));
  playSound("tap");
  render();
  if (refs.viewAnalysisBtn && !refs.viewAnalysisBtn.hidden) {
    refs.viewAnalysisBtn.focus({ preventScroll: true });
  }
}

// Render one replay snapshot into the player board as a lightweight 10×10 grid of cell
// labels tinted by chip team. Deliberately simple (not the full canvas) so playback stays
// self-contained and SAST-safe.
function renderReplaySnapshot() {
  const { refs, BOARD_SIZE, t } = host;
  if (!activeReplayPlayback || !refs.replayPlayerBoard) return;
  const snapshot = activeReplayPlayback.snapshots[activeReplayPlayback.index];
  const total = activeReplayPlayback.snapshots.length;
  refs.replayPlayerBoard.hidden = false;
  refs.replayPlayerBoard.style.setProperty("--replay-board-size", String(BOARD_SIZE));
  const cells = snapshot.board.map((cell) => {
    const div = document.createElement("span");
    let className = "replay-cell";
    if (cell.corner) className += " corner";
    if (cell.chip === "A") className += " ruby";
    else if (cell.chip === "B") className += " cobalt";
    if (cell.seqCount > 0) className += " locked";
    if (cell.id === snapshot.lastPlacedCellId) className += " last";
    if (!cell.corner && !cell.chip && /[♥♦]$/.test(cell.label || "")) className += " red";
    div.className = className;
    div.textContent = cell.corner ? "★" : cell.label;
    return div;
  });
  refs.replayPlayerBoard.replaceChildren(...cells);
  if (refs.replayPlayerControls) {
    refs.replayPlayerControls.hidden = false;
  }
  if (refs.replayStepLabel) {
    refs.replayStepLabel.textContent = `${activeReplayPlayback.index} / ${total - 1}`;
  }
  if (refs.replayPrevBtn) refs.replayPrevBtn.disabled = activeReplayPlayback.index <= 0;
  if (refs.replayNextBtn) refs.replayNextBtn.disabled = activeReplayPlayback.index >= total - 1;
  const scores = snapshot.scores || { A: 0, B: 0 };
  const statusText =
    snapshot.winner && activeReplayPlayback.index === total - 1
      ? `${t("victory.winner", { team: t(snapshot.winner === "A" ? "status.rubyTeam" : "status.cobaltTeam") })} · ${t("victory.score", { a: scores.A, b: scores.B })}`
      : `${t("replay.progress", { n: activeReplayPlayback.index })} · ${t("victory.score", { a: scores.A, b: scores.B })}`;
  if (refs.replayPlayerStatus) {
    refs.replayPlayerStatus.textContent = statusText;
  }
  if (refs.replaySrSummary) {
    refs.replaySrSummary.textContent = t("replay.srSummary", { i: activeReplayPlayback.index, n: total - 1, status: statusText });
  }
  renderReplayEvalBar();
}

// Load a validated record into the player and show its first state.
function startReplayPlayback(record) {
  const { validateReplayRecord, replayGame, analyzeReplayAsync, t } = host;
  const clean = validateReplayRecord(record);
  if (!clean) {
    setReplayImportFeedback(t("replay.import.invalidRecord"));
    return false;
  }
  let result;
  try {
    result = replayGame(clean);
  } catch {
    setReplayImportFeedback(t("replay.import.playbackError"));
    return false;
  }
  // Deterministic offline analysis (fixed reference depth) for the eval bar + moments list.
  // Purely explanatory, it never touches gameplay. It runs in the bot worker (it took 0.6-0.8 s
  // on a throttled phone on the main thread), so the board shows at once and the bar and
  // moments fill in when it answers. Failures degrade gracefully to no bar.
  const playback = { snapshots: result.snapshots, index: 0, record: clean, analysis: null };
  activeReplayPlayback = playback;
  renderReplayAnalysis();
  renderReplaySnapshot();
  Promise.resolve()
    .then(() => analyzeReplayAsync(clean))
    .catch(() => null)
    .then((analysis) => {
      if (activeReplayPlayback !== playback) return;
      playback.analysis = analysis || { evalTimeline: [], moments: [] };
      renderReplayAnalysis();
      renderReplayEvalBar();
    });
  return true;
}

// Map a raw evaluator score (root = Ruby/team A perspective) to a 0..100 percentage for the
// eval bar. Squashed through a smooth tanh-like ratio so large tactical swings saturate near
// the ends without a runaway scale. Pure, deterministic, clock-free.
function evalToPercent(score) {
  if (!Number.isFinite(score)) return 50;
  const scale = 120_000; // ~an open-four advantage maps to a strong (not maxed) lean
  const squashed = score / (Math.abs(score) + scale);
  return Math.round((squashed + 1) * 50);
}

// Render the eval bar for the current playback step. Snapshot index 0 = initial deal (neutral
// 50%); index i (>=1) reflects evalTimeline[i-1] (the eval AFTER ply i-1). Reduced-motion +
// forced-colors friendly: the fill width is set inline and CSS owns the transition/hi-contrast.
function renderReplayEvalBar() {
  const { refs, t } = host;
  if (!refs.replayEvalBar || !refs.replayEvalFill || !activeReplayPlayback) return;
  const timeline = activeReplayPlayback.analysis?.evalTimeline || [];
  if (timeline.length === 0) {
    refs.replayEvalBar.hidden = true;
    return;
  }
  refs.replayEvalBar.hidden = false;
  const step = activeReplayPlayback.index;
  let score = 0;
  if (step >= 1) {
    const entry = timeline[Math.min(step - 1, timeline.length - 1)];
    score = typeof entry === "number" ? entry : entry?.eval ?? 0;
  }
  const percent = evalToPercent(score);
  refs.replayEvalFill.style.width = `${percent}%`;
  const lean = percent > 55 ? t("analysis.lean.ruby") : percent < 45 ? t("analysis.lean.cobalt") : t("analysis.lean.even");
  refs.replayEvalBar.setAttribute("aria-label", t("analysis.evalBar.aria", { percent, lean }));
}

// Render the post-game moments list + a one-line summary. i18n KEYS from shared/analysis.js
// are resolved to the active locale here; the DOM is built with createElement/textContent
// only (SAST-clean). Stepping to a flagged moment's ply is offered as a jump button.
function renderReplayAnalysis() {
  const { refs, t } = host;
  if (!refs.replayAnalysisSection || !activeReplayPlayback) return;
  if (!refs.replayAnalysisMoments) return;
  if (!activeReplayPlayback.analysis) {
    // Still running in the worker.
    refs.replayAnalysisSection.hidden = false;
    refs.replayAnalysisMoments.replaceChildren();
    if (refs.replayAnalysisSummary) refs.replayAnalysisSummary.textContent = t("analysis.pending");
    return;
  }
  const moments = activeReplayPlayback.analysis.moments || [];
  if (moments.length === 0) {
    refs.replayAnalysisSection.hidden = false;
    refs.replayAnalysisMoments.replaceChildren();
    if (refs.replayAnalysisSummary) {
      refs.replayAnalysisSummary.textContent = t("analysis.summary.clean");
    }
    return;
  }
  refs.replayAnalysisSection.hidden = false;
  if (refs.replayAnalysisSummary) {
    refs.replayAnalysisSummary.textContent = `${t("analysis.summary.count")} ${moments.length}`;
  }
  const items = moments.map((moment) => {
    const li = document.createElement("li");
    li.className = "replay-moment";

    const kindLabel = document.createElement("span");
    kindLabel.className = "replay-moment-kind";
    kindLabel.textContent = t(moment.ko);

    const plyLabel = document.createElement("span");
    plyLabel.className = "replay-moment-ply";
    plyLabel.textContent = `${moment.ply + 1}${t("analysis.moment.plySuffix")}`;

    const jumpBtn = document.createElement("button");
    jumpBtn.type = "button";
    jumpBtn.className = "ghost-button replay-moment-jump";
    jumpBtn.textContent = t("analysis.moment.jump");
    jumpBtn.setAttribute("aria-label", `${t(moment.ko)} ${moment.ply + 1}${t("analysis.moment.plySuffix")}`);
    jumpBtn.addEventListener("click", () => {
      if (!activeReplayPlayback) return;
      const total = activeReplayPlayback.snapshots.length;
      activeReplayPlayback.index = Math.min(total - 1, Math.max(0, moment.ply + 1));
      renderReplaySnapshot();
    });

    li.append(plyLabel, kindLabel, jumpBtn);
    return li;
  });
  refs.replayAnalysisMoments.replaceChildren(...items);
}

function stepReplay(delta) {
  if (!activeReplayPlayback) return;
  const total = activeReplayPlayback.snapshots.length;
  const next = Math.min(total - 1, Math.max(0, activeReplayPlayback.index + delta));
  if (next === activeReplayPlayback.index) return;
  activeReplayPlayback.index = next;
  renderReplaySnapshot();
}

function setReplayImportFeedback(text) {
  const { refs } = host;
  if (refs.replayImportFeedback) {
    refs.replayImportFeedback.textContent = text || "";
  }
}

async function copyReplayShareString(record) {
  const { encodeReplayString, setFlashMessage, writeToClipboard, playSound, render, t } = host;
  const encoded = encodeReplayString(record);
  if (!encoded) {
    setFlashMessage(t("replay.share.buildFailed"));
    render();
    return;
  }
  window.__sequenceLastReplayShareString = encoded;
  const copied = await writeToClipboard(encoded);
  setFlashMessage(
    copied
      ? t("replay.share.copied")
      : t("share.copyFailed")
  );
  if (copied) playSound("tap");
  render();
}

function renderReplayList() {
  const { refs, getStoredReplays, setStoredReplays, t } = host;
  if (!refs.replayList) return;
  const items = getStoredReplays().map((entry) => {
    const li = document.createElement("li");
    li.className = "replay-list-item";

    const meta = document.createElement("div");
    meta.className = "replay-item-meta";
    const label = document.createElement("span");
    label.className = "replay-item-label";
    label.textContent = replayEntryLabel(entry);
    const when = document.createElement("span");
    when.className = "replay-item-when";
    when.textContent = entry.savedAt ? entry.savedAt.slice(0, 10) : "";
    meta.append(label, when);

    const actions = document.createElement("div");
    actions.className = "replay-item-actions";

    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "primary-button replay-play-btn";
    playBtn.textContent = t("replay.list.play");
    playBtn.setAttribute("aria-label", t("replay.list.playAria", { label: label.textContent }));
    playBtn.addEventListener("click", () => {
      if (startReplayPlayback(entry.record)) {
        setReplayImportFeedback("");
      }
    });

    const shareBtn = document.createElement("button");
    shareBtn.type = "button";
    shareBtn.className = "ghost-button replay-share-btn";
    shareBtn.textContent = t("replay.list.share");
    shareBtn.setAttribute("aria-label", t("replay.list.shareAria", { label: label.textContent }));
    shareBtn.addEventListener("click", () => copyReplayShareString(entry.record));

    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "ghost-button replay-delete-btn";
    deleteBtn.textContent = t("replay.list.delete");
    deleteBtn.setAttribute("aria-label", t("replay.list.deleteAria", { label: label.textContent }));
    deleteBtn.addEventListener("click", () => {
      setStoredReplays(getStoredReplays().filter((existing) => existing.id !== entry.id));
      persistStoredReplays();
      renderReplayList();
    });

    actions.append(playBtn, shareBtn, deleteBtn);
    li.append(meta, actions);
    return li;
  });
  refs.replayList.replaceChildren(...items);
  if (refs.replayEmpty) {
    refs.replayEmpty.hidden = getStoredReplays().length > 0;
  }
}

export function openReplayModal() {
  const { refs, setBackgroundInert, t } = host;
  if (!refs.replayModal) return;
  replayPreviousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  // The idle status line is authored Korean markup; repaint it in the active locale until a
  // replay is loaded (playback overwrites it with the step status).
  if (!activeReplayPlayback && refs.replayPlayerStatus) {
    refs.replayPlayerStatus.textContent = t("replay.status.idle");
  }
  renderReplayList();
  refs.replayModal.hidden = false;
  document.body.classList.add("help-open");
  refs.replayBtn?.setAttribute("aria-expanded", "true");
  setBackgroundInert(true, refs.replayModal);
  refs.replayCloseBtn?.focus();
}

export function closeReplayModal() {
  const { refs, setBackgroundInert } = host;
  if (!refs.replayModal) return;
  refs.replayModal.hidden = true;
  document.body.classList.remove("help-open");
  refs.replayBtn?.setAttribute("aria-expanded", "false");
  setBackgroundInert(false, refs.replayModal);
  if (replayPreviousFocus && replayPreviousFocus.isConnected) {
    replayPreviousFocus.focus();
  } else {
    refs.replayBtn?.focus();
  }
}

function importReplayFromInput() {
  const { refs, decodeReplayString, playSound, t } = host;
  const raw = refs.replayImportInput?.value || "";
  const record = decodeReplayString(raw.trim());
  if (!record) {
    setReplayImportFeedback(t("replay.import.unrecognized"));
    return;
  }
  if (startReplayPlayback(record)) {
    setReplayImportFeedback(t("replay.import.loaded", { desc: describeReplayRecord(record) }));
    playSound("tap");
  }
}

// Open the replay modal preloaded with the just-finished local game, playing straight into
// the analysis view (moments list + eval bar). Read-only: it reuses the same validated
// pending record the save flow uses, so it never affects gameplay or stats.
export function openAnalysisForPending() {
  const { getPendingReplay, setFlashMessage, announcePolite, t, render } = host;
  const pendingReplayToSave = getPendingReplay();
  if (!pendingReplayToSave) {
    setFlashMessage(t("analysis.none"));
    render();
    return;
  }
  openReplayModal();
  if (startReplayPlayback(pendingReplayToSave)) {
    setReplayImportFeedback("");
    announcePolite(t("analysis.opened"));
  }
}

// Register the replay-modal event listeners. Called once by app.js right after the bind so
// `host.refs` is populated. Kept byte-identical to the original app.js registration block.
export function wireReplayControllerEvents() {
  const { refs } = host;
  refs.replayBtn?.addEventListener("click", openReplayModal);
  refs.replayCloseBtn?.addEventListener("click", closeReplayModal);
  refs.saveReplayBtn?.addEventListener("click", savePendingReplay);
  refs.viewAnalysisBtn?.addEventListener("click", openAnalysisForPending);
  refs.replayModal?.addEventListener("click", (event) => {
    if (event.target instanceof HTMLElement && event.target.dataset.replayDismiss != null) {
      closeReplayModal();
    }
  });
  refs.replayPrevBtn?.addEventListener("click", () => stepReplay(-1));
  refs.replayNextBtn?.addEventListener("click", () => stepReplay(1));
  refs.replayImportBtn?.addEventListener("click", importReplayFromInput);
  refs.replayImportInput?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      importReplayFromInput();
    }
  });
}
