// Client WebSocket NETWORK / RECONNECT slice. Owns the whole socket lifecycle: opening the
// connection, the open/message/close handlers, exponential-backoff reconnect scheduling plus
// its countdown UI, the offline banner reconnect controls, and the low-level send path. This
// slice is more coupled than the render slice — it calls many peer functions that STAY in
// app.js (render, setFlashMessage, applyRoomSnapshot, reconnectToSavedRoom, …) and touches
// shared mutable state (clientState, refs, safeLocalStorage). Following the board-paint.js /
// board-render.js precedent, every one of those peer references is injected once at app.js boot
// through a single module-scoped `host` handle via bindNetClientContext(); the ~430 extracted
// lines therefore move here byte-identical, each function pulling the identifiers it needs off
// `host` with a leading destructuring line (only the injected identifiers change). The two
// module-scope vars the message handler shares with app.js (spectatorClosedRecoveryAttempted)
// and the live solo runtime instance (localSoloRuntime) are threaded through getter/setter
// callbacks so both sides always see the same value. The recursive window.setTimeout(connectSocket)
// resolves to this module-local connectSocket, so reconnect backoff stays entirely in-module.

// Reconnect backoff tuning. Base 1.5s doubles per attempt, capped at 30s, with up to 400ms of
// jitter so a mass reconnect (server restart) does not thundering-herd. After 8 attempts the
// auto-reconnect pauses and the user must retry manually. These live here because only the
// functions in this module read them.
import { t } from "./i18n.js";

const RECONNECT_BACKOFF_BASE_MS = 1500;
const RECONNECT_BACKOFF_MAX_MS = 30_000;
const RECONNECT_BACKOFF_JITTER_MS = 400;
const RECONNECT_MAX_ATTEMPTS = 8;

let host = null;

export function bindNetClientContext(context) {
  host = context;
}

export function formatRetryDelay(ms) {
  if (!ms || ms <= 0) {
    return t("conn.retryDelay.soon");
  }
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  return t("conn.retryDelay.seconds", { s: seconds });
}

export function clearReconnectCountdownTimer() {
  const { clientState } = host;
  if (clientState.reconnectCountdownTimer) {
    window.clearInterval(clientState.reconnectCountdownTimer);
  }
  clientState.reconnectCountdownTimer = null;
  clientState.reconnectCountdownDeadline = 0;
}

function updateReconnectCountdownUi() {
  const { clientState, refs } = host;
  if (!refs.offlineText || !refs.offlineBanner || refs.offlineBanner.hidden) {
    clearReconnectCountdownTimer();
    clientState.reconnectDelayMs = 0;
    return;
  }
  if (clientState.socketReady || clientState.reconnectPaused) {
    clearReconnectCountdownTimer();
    return;
  }
  const remaining = Math.max(0, clientState.reconnectCountdownDeadline - Date.now());
  clientState.reconnectDelayMs = remaining;
  const delayLabel = formatRetryDelay(remaining);
  const attempts = clientState.reconnectAttempts || 1;
  const maxAttempts = RECONNECT_MAX_ATTEMPTS;
  refs.connectionIndicator.textContent = t("conn.recovering", {
    attempts: clientState.reconnectAttempts ? t("conn.recoveringAttempts", { count: clientState.reconnectAttempts }) : "",
    delay: t("conn.recoveringDelay", { delay: delayLabel }),
  });
  refs.offlineText.textContent = t("conn.banner.countdown", { attempts, max: maxAttempts, delay: delayLabel });
  if (remaining <= 0) {
    clearReconnectCountdownTimer();
  }
}

function scheduleReconnectCountdown(delayMs) {
  const { clientState } = host;
  clearReconnectCountdownTimer();
  clientState.reconnectDelayMs = Number(delayMs) > 0 ? Math.max(0, Number(delayMs)) : 0;
  if (clientState.reconnectDelayMs <= 0) {
    return;
  }
  clientState.reconnectCountdownDeadline = Date.now() + clientState.reconnectDelayMs;
  clientState.reconnectCountdownTimer = window.setInterval(updateReconnectCountdownUi, 1000);
  updateReconnectCountdownUi();
}

export function sendSocket(payload) {
  const { clientState, getLocalSoloRuntime, markPlayerActionTempo, setFlashMessage } = host;
  const type = payload?.type;
  if (type === "play_card" || type === "discard_dead" || type === "discard_to_pile" || type === "draw_from_deck") {
    // Every gameplay action funnels through here (mouse, keyboard, auto-move), making
    // this the one reliable place to measure the player's action-to-action tempo.
    markPlayerActionTempo();
  }
  if (clientState.localMode) {
    getLocalSoloRuntime()?.handle(payload);
    return;
  }
  if (!clientState.socketReady || !clientState.socket) {
    setFlashMessage(t("conn.waitingServer"));
    return;
  }
  // socketReady can briefly be true while the socket is already in the CLOSING state (the
  // close event fires on the next tick), and ws.send() in that window throws or silently
  // drops the frame depending on the browser. Wrap so a stray click during disconnect does
  // not bubble into the click handler with an unhandled exception.
  try {
    clientState.socket.send(JSON.stringify(payload));
  } catch {
    setFlashMessage(t("conn.closing"));
  }
}

function getWebSocketCloseLabel(event = {}) {
  const code = typeof event.code === "number" ? event.code : null;
  const reason = typeof event.reason === "string" ? event.reason.trim() : "";
  if (!code) {
    return reason ? t("conn.close.withReason", { reason }) : t("conn.close.plain");
  }
  if (code === 1000) {
    return t("conn.close.normal");
  }
  if (code === 1001) {
    return t("conn.close.goingAway");
  }
  if (code === 1006) {
    return t("conn.close.abnormal");
  }
  if (code === 1011) {
    return t("conn.close.serverError");
  }
  return t("conn.close.code", { code, reason: reason ? t("conn.close.reason", { reason }) : "" });
}

export function connectSocket() {
  const {
    clientState,
    refs,
    safeLocalStorage,
    STORAGE_KEYS,
    urlRoomCode,
    CLIENT_PROTOCOL_VERSION,
    DEFAULT_MAX_MATCH_HISTORY,
    getSpectatorClosedRecoveryAttempted,
    setSpectatorClosedRecoveryAttempted,
    render,
    setFlashMessage,
    reportClientError,
    warnProtocolMismatch,
    shouldReconnectSavedRoom,
    reconnectToSavedRoom,
    maybeAutoJoinSharedRoom,
    announceAssertive,
    setJoinRolePreference,
    applyJoinServerErrorHint,
    normalizeRoomCode,
    normalizePlayerName,
    setChatFeedback,
    playSound,
    updateUrlRoom,
    clearBotThinkingTimer,
    saveSessionMeta,
    applyRoomSnapshot,
    isOfflineOnlyRuntime,
    applyQueueStatus,
    applyMatchFound,
    engineText,
  } = host;
  if (clientState.localMode) {
    return;
  }
  clientState.reconnectPaused = false;
  clientState.reconnectDelayMs = 0;
  clearReconnectCountdownTimer();
  if (isOfflineOnlyRuntime()) {
    refs.connectionIndicator.textContent = t("conn.noServer");
    setFlashMessage(t("conn.staticHostNotice"));
    render();
    return;
  }
  const protocol = window.location.protocol === "https:" ? "wss" : "ws";
  // Every handler below acts only while its own socket is the current one: a manual retry
  // replaces a socket that is still connecting, and the replaced socket's late `close` used
  // to schedule yet another connection, leaving the current one orphaned.
  let socket;
  try {
    socket = new WebSocket(`${protocol}://${window.location.host}/ws`);
    clientState.socket = socket;
  } catch {
    clientState.reconnectDelayMs = 0;
    clearReconnectCountdownTimer();
    refs.connectionIndicator.textContent = t("conn.noServer");
    setFlashMessage(t("conn.unreachableFlash"));
    showOfflineBanner(t("conn.unreachableBanner"), {
      offline: true,
      buttonLabel: t("banner.offline.retry"),
      showOfflineFallback: canFallbackToOfflineSolo(),
    });
    render();
    return;
  }

  socket.addEventListener("open", () => {
    if (socket !== clientState.socket) return;
    clientState.socketReady = true;
    // Each new connection must rejoin the saved room; this flag used to stay set after the
    // first reconnect, so the second drop left the client off the room while the UI said
    // "connected" and every action failed.
    clientState.reconnectAttempted = false;
    if (clientState.reconnectTimer) {
      window.clearTimeout(clientState.reconnectTimer);
      clientState.reconnectTimer = null;
    }
    clientState.reconnectAttempts = 0;
    clientState.reconnectDelayMs = 0;
    clearReconnectCountdownTimer();
    refs.connectionIndicator.textContent = t("conn.live");
    clientState.reconnectPaused = false;
    hideOfflineBanner();
    render();
  });

  socket.addEventListener("message", (event) => {
    if (socket !== clientState.socket) return;
    let payload;
    try {
      payload = JSON.parse(event.data);
    } catch (error) {
      // Corrupted frames can happen with buggy middleboxes or proxies; drop them and keep playing.
      reportClientError("ws-parse-error", error?.message || "invalid server frame", {
        stack: typeof event.data === "string" ? event.data.slice(0, 200) : undefined,
      });
      return;
    }
    if (!payload || typeof payload !== "object" || typeof payload.type !== "string") {
      reportClientError("ws-shape-error", "non-object server frame");
      return;
    }

    if (payload.type === "hello") {
      // A brand-new session has no seat anywhere. Persist only the session id here:
      // saveSessionMeta() would also store the ?room= code as the "saved room", which turned a
      // first visit from an invite link into a reconnect_room attempt that failed ("재접속할
      // 저장된 좌석이…") and dropped the invite.
      const freshSession = !clientState.sessionId;
      if (freshSession) {
        clientState.sessionId = payload.sessionId;
        safeLocalStorage.set(STORAGE_KEYS.session, payload.sessionId);
      }
      if (payload.protocolVersion != null && payload.protocolVersion !== CLIENT_PROTOCOL_VERSION) {
        warnProtocolMismatch(payload.protocolVersion);
      }
      if (!freshSession && shouldReconnectSavedRoom()) {
        reconnectToSavedRoom();
      } else {
        maybeAutoJoinSharedRoom();
      }
      return;
    }

    if (payload.type === "session_taken_over") {
      // Another tab of this browser claimed the same seat. Show the message but do NOT
      // attempt to reconnect — that would just claim the seat back from the active tab and
      // start a ping-pong. The close handler honours sessionTakenOver to skip backoff.
      setFlashMessage(payload.message ? engineText(payload.message) : t("conn.takenOver"));
      announceAssertive(t("conn.takenOverAnnounce"));
      clientState.sessionTakenOver = true;
      return;
    }
    if (payload.type === "error") {
      const message = payload.message || t("conn.requestFailed");
      if (message.includes("관전 입장이 닫혀 있습니다") && !message.includes("방이 가득 찼고")) {
        setJoinRolePreference("player");
        applyJoinServerErrorHint(message);
        const recoveredRoomCode = normalizeRoomCode(
          refs.joinCode?.value || clientState.roomCode || urlRoomCode || ""
        );
        const recoveredName = normalizePlayerName(
          refs.joinName?.value || safeLocalStorage.get(STORAGE_KEYS.name) || clientState.lastName || ""
        );
        if (
          !getSpectatorClosedRecoveryAttempted() &&
          recoveredRoomCode &&
          recoveredName &&
          clientState.socketReady &&
          clientState.roomCode === "" &&
          clientState.game == null &&
          refs.joinRoomBtn
        ) {
          setSpectatorClosedRecoveryAttempted(true);
          refs.joinRoomBtn.disabled = true;
          window.setTimeout(() => {
            if (clientState.roomCode === "" && clientState.yourSeatIndex == null) {
              refs.joinRoomBtn.disabled = false;
            }
          }, 1500);
          if (refs.joinName) {
            refs.joinName.value = recoveredName;
          }
          if (refs.joinCode) {
            refs.joinCode.value = recoveredRoomCode;
          }
          setFlashMessage(t("join.rejoinAsPlayer", { code: recoveredRoomCode }));
          clientState.lastName = recoveredName;
          clientState.roomCode = recoveredRoomCode;
          sendSocket({
            type: "join_room",
            name: recoveredName,
            roomCode: recoveredRoomCode,
            sessionId: clientState.sessionId,
            role: "player",
          });
          render();
          return;
        }
        setFlashMessage(t("join.spectatorClosedRetry"));
        return;
      }
      if (message.includes("방이 가득 찼고 관전 입장이 닫혀 있습니다")) {
        applyJoinServerErrorHint(message);
        setFlashMessage(t("join.fullAndClosed"));
        return;
      }
      // Matching below keeps reading the raw (Korean) server text; only the display is mapped.
      setFlashMessage(engineText(message));
      applyJoinServerErrorHint(message);
      if (message.includes("채팅")) {
        setChatFeedback(engineText(message), "error");
      }
      playSound("error");
      // A non-existent room code in the URL would otherwise auto-rejoin and fail again on
      // every reload — drop the ?room= param so the user lands on the lobby clean.
      if (message.includes("존재하지 않는 방")) {
        clientState.roomCode = "";
        updateUrlRoom();
        render();
        return;
      }
      if (message.includes("재접속")) {
        clientState.roomCode = "";
        clientState.roomPhase = "idle";
        clientState.yourRole = "none";
        clientState.yourSeatIndex = null;
        clientState.teamSize = 3;
        clientState.requiredPlayers = 6;
        clientState.occupiedSeats = 0;
        clientState.spectatorCount = 0;
        clientState.spectators = [];
        clientState.allowSpectators = true;
        clearBotThinkingTimer();
        clientState.rematchMode = "all";
        clientState.rematchVoteSeatIndexes = [];
        clientState.rematchRequiredVotes = 0;
        clientState.matchHistory = [];
        clientState.maxMatchHistory = DEFAULT_MAX_MATCH_HISTORY;
        clientState.game = null;
        clientState.pendingStep = null;
        saveSessionMeta();
        updateUrlRoom();
      }
      render();
      return;
    }

    // Quick-match queue (FEAT-004, Axis C): the server emits queue_status while the socket
    // waits and match_found once a pair forms. Both route into app.js peer handlers.
    if (payload.type === "queue_status") {
      if (typeof applyQueueStatus === "function") {
        applyQueueStatus(payload);
      }
      return;
    }

    if (payload.type === "match_found") {
      if (typeof applyMatchFound === "function") {
        applyMatchFound(payload);
      }
      return;
    }

    if (payload.type === "room_snapshot") {
      applyRoomSnapshot(payload);
    }
  });

  socket.addEventListener("close", (event) => {
    if (clientState.localMode || socket !== clientState.socket) {
      return;
    }
    clientState.socketReady = false;
    // The server drops a socket's quick-match entry when it closes; a client still showing
    // "waiting" would wait forever.
    if (clientState.quickMatchQueued) {
      clientState.quickMatchQueued = false;
      clientState.quickMatchStatus = null;
      setFlashMessage(t("quickMatch.droppedOnClose"));
    }
    if (clientState.sessionTakenOver) {
      // Another tab took over this seat — do not reconnect, that would just take it back
      // and start a ping-pong. Show a quiet "this tab is dormant" banner state.
      clearReconnectCountdownTimer();
      refs.connectionIndicator.textContent = t("conn.takenOverIndicator");
      showOfflineBanner(t("conn.dormantBanner"), {
        reconnectsPaused: true,
        buttonLabel: t("conn.reconnect"),
      });
      render();
      return;
    }
    clientState.reconnectAttempts = Math.min(clientState.reconnectAttempts + 1, 10);
    if (clientState.reconnectAttempts >= RECONNECT_MAX_ATTEMPTS) {
      clientState.reconnectPaused = true;
      clientState.reconnectDelayMs = 0;
      clearReconnectCountdownTimer();
      refs.connectionIndicator.textContent = t("conn.failedIndicator");
      setFlashMessage(t("conn.autoReconnectStopped"));
      const closeMessage = getWebSocketCloseLabel(event);
      showOfflineBanner(t("conn.banner.manual", { message: closeMessage }), {
        reconnectsPaused: true,
        buttonLabel: t("conn.manualReconnect"),
        showOfflineFallback: canFallbackToOfflineSolo(),
      });
      render();
      return;
    }
    // Surface the attempt count so the user has a progress signal — without it, a permanently
    // broken network looks identical to a healthy retry loop and the user can't tell whether
    // to wait or click "지금 다시 시도". `aria-live="polite"` on the indicator means the
    // screen reader announces each attempt change.
    const exponential = RECONNECT_BACKOFF_BASE_MS * Math.pow(2, clientState.reconnectAttempts - 1);
    const capped = Math.min(exponential, RECONNECT_BACKOFF_MAX_MS);
    const jitter = Math.floor(Math.random() * RECONNECT_BACKOFF_JITTER_MS);
    const nextDelay = capped + jitter;
    clientState.reconnectDelayMs = nextDelay;
    refs.connectionIndicator.textContent = t("conn.retryingIndicator", { n: clientState.reconnectAttempts });
    const closeMessage = getWebSocketCloseLabel(event);
    showOfflineBanner(
      t("conn.banner.reconnecting", {
        message: closeMessage,
        n: clientState.reconnectAttempts,
        max: RECONNECT_MAX_ATTEMPTS,
        delay: formatRetryDelay(nextDelay),
      }),
      { reconnectsPaused: false, buttonLabel: t("banner.offline.retry") }
    );
    scheduleReconnectCountdown(nextDelay);
    render();
    clientState.reconnectTimer = window.setTimeout(connectSocket, nextDelay);
  });
}

export function canFallbackToOfflineSolo() {
  const { clientState } = host;
  if (clientState.localMode) {
    return false;
  }
  if (!clientState.roomCode) {
    return true;
  }
  return clientState.roomPhase !== "playing";
}

export function showOfflineBanner(message, options = {}) {
  const { refs, announcePolite } = host;
  if (!refs.offlineBanner) return;
  refs.offlineBanner.hidden = false;
  const buttonLabel = typeof options.buttonLabel === "string" ? options.buttonLabel : null;
  const fallbackLabel =
    typeof options.fallbackLabel === "string" ? options.fallbackLabel : t("banner.offline.fallback");
  if (buttonLabel && refs.offlineRetryBtn) {
    refs.offlineRetryBtn.textContent = buttonLabel;
  } else if (refs.offlineRetryBtn) {
    refs.offlineRetryBtn.textContent = t("banner.offline.retry");
  }
  if (refs.offlineText && typeof message === "string") {
    refs.offlineText.textContent = message;
  } else if (!message && options.message) {
    refs.offlineText.textContent = options.message;
  }
  const isOffline = Boolean(options.offline);
  const isPaused = Boolean(options.reconnectsPaused);
  const state = isOffline ? "offline" : isPaused ? "stalled" : "retrying";
  refs.offlineBanner.setAttribute("data-reconnect-state", state);
  if (refs.offlineFallbackSoloBtn) {
    if (Boolean(options.showOfflineFallback)) {
      refs.offlineFallbackSoloBtn.hidden = false;
      refs.offlineFallbackSoloBtn.textContent = fallbackLabel;
    } else {
      refs.offlineFallbackSoloBtn.hidden = true;
    }
  }
  if (typeof announcePolite === "function") {
    announcePolite(message || t("conn.reconnectingAnnounce"));
  }
}

export function hideOfflineBanner() {
  const { refs } = host;
  if (!refs.offlineBanner) return;
  refs.offlineBanner.hidden = true;
  refs.offlineBanner.removeAttribute("data-reconnect-state");
  if (refs.offlineFallbackSoloBtn) {
    refs.offlineFallbackSoloBtn.hidden = true;
  }
}

export function forceReconnectNow() {
  const { clientState } = host;
  if (clientState.localMode) {
    return;
  }
  clientState.reconnectPaused = false;
  if (clientState.reconnectTimer) {
    window.clearTimeout(clientState.reconnectTimer);
    clientState.reconnectTimer = null;
  }
  clearReconnectCountdownTimer();
  // User-initiated retry resets the backoff so the next attempt is fast.
  clientState.reconnectDelayMs = 0;
  clientState.reconnectAttempts = 0;
  if (clientState.socket && clientState.socket.readyState !== WebSocket.CLOSED) {
    try {
      clientState.socket.close();
    } catch {
      // ignore
    }
  }
  connectSocket();
}
