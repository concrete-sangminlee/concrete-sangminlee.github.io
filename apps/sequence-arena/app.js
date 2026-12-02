import { BOARD_SIZE, REQUIRED_SEQUENCES, TEAM_META, getLegalTargets } from "./shared/game-core.js";
import { LocalSoloRuntime } from "./shared/local-solo.js";
import {
  dailyDateKey,
  dailyChallengeNumber,
  dailySeed,
  normalizeDailyResults,
  recordDailyResult,
  computeDailyStreak,
  normalizeSoloStats,
  recordSoloResult,
  formatDailyShareText,
  formatWeeklyShareText,
} from "./shared/daily.js";
import {
  COURT_RANKS,
  pipLayoutForRank,
  bindBoardPaintContext,
  drawRoundedRect,
  drawChip,
  drawBoardTargetMarker,
  drawCardFaceDetails,
} from "./client/board-paint.js";
import { BOARD_LOGICAL_SIZE, bindBoardRenderContext, drawBoard } from "./client/board-render.js";
import {
  bindNetClientContext,
  connectSocket,
  sendSocket,
  showOfflineBanner,
  hideOfflineBanner,
  forceReconnectNow,
  canFallbackToOfflineSolo,
  clearReconnectCountdownTimer,
  formatRetryDelay,
} from "./client/net-client.js";
import { bindReplayControllerContext, closeReplayModal, wireReplayControllerEvents } from "./client/replay-controller.js";
import { HAPTIC, playSoundPattern } from "./client/sound-bank.js";
import { createIcon, mountIcons, setIcon } from "./client/icons.js";
import { TUTORIAL_SEED, TUTORIAL_STEPS, createTutorialMachine } from "./client/tutorial.js";
import { createTouchAim } from "./client/touch-aim.js";
import {
  buildDailyCalendar,
  buildStatsSummary,
  buildWeeklyLeaderboardView,
  buildProgressionView,
  buildHomeMetaView,
} from "./client/stats-view.js";
import {
  buildReplayRecord,
  validateReplayRecord,
  encodeReplayString,
  decodeReplayString,
  replayGame,
} from "./shared/replay.js";
import {
  normalizeProgression,
  applyMatchResult,
  formatProgressionShareText,
  formatMetaProfileShareText,
  rankTitleForRating,
  ACHIEVEMENTS,
  COSMETICS,
} from "./shared/progression.js";
import {
  PUZZLE_PACKS,
  listPuzzles,
  loadPuzzle,
  scorePuzzleAttempt,
  buildGauntletRun,
  advanceGauntlet,
  currentGauntletStage,
  createSurvivalState,
  recordSurvival,
  survivalGameSeed,
  scoreTimeAttack,
  GAUNTLET_TIERS,
  PUZZLE_RUSH_LENGTH,
  buildPuzzleRush,
  advancePuzzleRush,
  currentRushPuzzle,
  scorePuzzleRush,
  CAMPAIGN_CHAPTERS,
  computeCampaignProgress,
  formatPuzzleShareText,
  formatGauntletShareText,
  formatSurvivalShareText,
  formatTimeAttackShareText,
  formatPuzzleRushShareText,
} from "./shared/solo-modes.js";
import {
  analyzeReplay,
  explainMove,
  MOMENT_KINDS,
  EXPLAIN_TAGS,
} from "./shared/analysis.js";
import { sanitizeName, ROOM_CODE_PATTERN, MAX_ROOM_CODE_LENGTH } from "./shared/validation.js";
import {
  t,
  getLocale,
  setLocale,
  activeLocale,
  applyStaticTranslations,
  LOCALE_STORAGE_KEY,
  LOCALES,
  catalog,
} from "./client/i18n.js";
import { localizeEngineText, localizeName } from "./client/engine-text.js";
import { createBotWorkerClient, trustedScriptURL } from "./client/bot-worker-client.js";
import { chooseBotAction } from "./shared/bot-ai.js";

// Adopt the persisted locale before any module-level t() call (boot-time labels and the
// constants below), so an English session never starts with Korean copy.
getLocale();

// Engine / runtime / server messages (game-core log lines, local-solo system messages, server
// errors and broadcasts) arrive as Korean text — their tests assert that copy. English mode
// maps the known templates where they are displayed; Korean mode shows them untouched.
function engineText(text) {
  return activeLocale() === "en" ? localizeEngineText(text) : text;
}

// Runtime-generated seat names ("코발트 봇", the default "플레이어") follow the locale on screen;
// user-entered names pass through unchanged.
function displayName(name) {
  return activeLocale() === "en" ? localizeName(name) : name;
}

// Solo bot moves for the slow tiers are searched in a Web Worker so the page keeps
// responding; the worker starts on the first such move.
// The same worker runs the post-game analysis (the replay modal's eval bar and moments).
const botWorker = createBotWorkerClient({ chooseFallback: chooseBotAction, analyzeFallback: analyzeReplay });
const chooseSoloBotAction = botWorker.chooseAction;

const STORAGE_KEYS = {
  session: "sequence-arena-session",
  room: "sequence-arena-room",
  name: "sequence-arena-name",
  soundMuted: "sequence-arena-sound-muted",
  hapticsMuted: "sequence-arena-haptics-muted",
  soundVolume: "sequence-arena-sound-volume",
  hapticsIntensity: "sequence-arena-haptics-intensity",
  // One-time repair marker for the volume/intensity values the null→0 bug persisted (below).
  feedbackLevelsRepaired: "sequence-arena-feedback-levels-v2",
  joinAsSpectator: "sequence-arena-join-as-spectator",
  turnNotifications: "sequence-arena-turn-notifications",
  preferredTeamSize: "sequence-arena-preferred-team-size",
  preferredBotDifficulty: "sequence-arena-preferred-bot-difficulty",
  theme: "sequence-arena-theme",
  locale: LOCALE_STORAGE_KEY,
  welcomed: "sequence-arena-welcomed",
  dailyResults: "sequence-arena-daily-results",
  soloStats: "sequence-arena-solo-stats",
  tutorialDone: "sequence-arena-tutorial-done",
  replays: "sequence-arena-replays",
  progression: "sequence-arena-progression",
  puzzleProgress: "sequence-arena-puzzle-progress",
  modeStats: "sequence-arena-mode-stats",
  campaignProgress: "sequence-arena-campaign-progress",
  // Client-side offline ranked standing (FEAT-004, Axis C). On the Pages static host — and
  // whenever no WebSocket server is present — the "ranked" experience degrades to this local
  // Elo standing computed from the player's own progression rating (vs bot-tier anchors).
  // Free-tier: NO networked global ladder; this is a personal, offline standing.
  rankedProfile: "sequence-arena-ranked-profile",
};

// Cap the stored replay list so localStorage stays bounded (mirrors matchHistory .slice and
// daily MAX_RESULT_DAYS bounding). Newest replays are kept.
const MAX_STORED_REPLAYS = 20;

// Canonical public URL used in the daily-challenge share text. The Pages PWA is the one
// no-cost URL that works for every recipient, so share text always points there even when
// this client happens to run against a manually deployed WebSocket host.
const PAGES_PUBLIC_URL = "https://concrete-sangminlee.github.io/sequence-arena/";

const canvas = document.getElementById("game-canvas");
const ctx = canvas.getContext("2d");
bindBoardPaintContext(ctx);
// Backing-store cap for syncBoardCanvasResolution(); declared up here (not next to it) because
// render() calls that sync, and render() can run before the bottom of this module is reached.
const BOARD_BACKING_MAX_PX = 2048;
// Below this displayed width (phones) the board paints its compact, big-face variant.
const COMPACT_BOARD_MAX_CSS_PX = 520;
let boardIsCompact = false;

const refs = {
  createForm: document.getElementById("create-form"),
  joinForm: document.getElementById("join-form"),
  createRoomBtn: document.getElementById("create-room-btn"),
  quickMatchBtn: document.getElementById("quick-match-btn"),
  quickMatchStatus: document.getElementById("quick-match-status"),
  quickMatchNote: document.getElementById("quick-match-note"),
  dailyChallengeBtn: document.getElementById("daily-challenge-btn"),
  modesBtn: document.getElementById("modes-btn"),
  modesModal: document.getElementById("modes-modal"),
  modesCloseBtn: document.getElementById("modes-close-btn"),
  modesModeList: document.getElementById("modes-mode-list"),
  modesCampaignList: document.getElementById("modes-campaign-list"),
  modesPuzzleList: document.getElementById("modes-puzzle-list"),
  soloStatsStrip: document.getElementById("solo-stats-strip"),
  homeMetaCard: document.getElementById("home-meta-card"),
  homeMetaRank: document.getElementById("home-meta-rank"),
  homeMetaStats: document.getElementById("home-meta-stats"),
  homeMetaXp: document.getElementById("home-meta-xp"),
  homeMetaXpFill: document.getElementById("home-meta-xp-fill"),
  homeMetaGoalsList: document.getElementById("home-meta-goals-list"),
  homeMetaEmpty: document.getElementById("home-meta-empty"),
  homeMetaStatsBtn: document.getElementById("home-meta-stats-btn"),
  homeMetaShareBtn: document.getElementById("home-meta-share-btn"),
  homeMetaLive: document.getElementById("home-meta-live"),
  statsMetaOverview: document.getElementById("stats-meta-overview"),
  statsMetaNext: document.getElementById("stats-meta-next"),
  statsMetaShareBtn: document.getElementById("stats-meta-share-btn"),
  joinRoomBtn: document.getElementById("join-room-btn"),
  gatewaySubtitle: document.getElementById("gateway-subtitle"),
  gatewayModeHint: document.getElementById("gateway-mode-hint"),
  joinAsSpectator: document.getElementById("join-as-spectator"),
  createName: document.getElementById("create-name"),
  joinName: document.getElementById("join-name"),
  createNameHint: document.getElementById("create-name-hint"),
  joinNameHint: document.getElementById("join-name-hint"),
  joinCode: document.getElementById("join-code"),
  joinCodeHint: document.getElementById("join-code-hint"),
  joinCodeLiveFeedback: document.getElementById("join-code-live-feedback"),
  joinCodePasteBtn: document.getElementById("join-code-paste-btn"),
  rubySeatLegend: document.getElementById("ruby-seat-legend"),
  cobaltSeatLegend: document.getElementById("cobalt-seat-legend"),
  currentOrigin: document.getElementById("current-origin"),
  copyCodeBtn: document.getElementById("copy-code-btn"),
  copyRoomBtn: document.getElementById("copy-room-btn"),
  copySpectatorLinkBtn: document.getElementById("copy-spectator-link-btn"),
  shareRoomBtn: document.getElementById("share-room-btn"),
  leaveRoomBtn: document.getElementById("leave-room-btn"),
  openRoomLink: document.getElementById("open-room-link"),
  installAppBtn: document.getElementById("install-app-btn"),
  notificationToggleBtn: document.getElementById("notification-toggle-btn"),
  soundToggleBtn: document.getElementById("sound-toggle-btn"),
  hapticsToggleBtn: document.getElementById("haptics-toggle-btn"),
  soundVolumeSlider: document.getElementById("sound-volume-slider"),
  soundVolumeValue: document.getElementById("sound-volume-value"),
  hapticIntensitySlider: document.getElementById("haptic-intensity-slider"),
  hapticIntensityValue: document.getElementById("haptic-intensity-value"),
  hapticSupportNote: document.getElementById("haptic-support-note"),
  helpBtn: document.getElementById("help-btn"),
  helpModal: document.getElementById("help-modal"),
  statsBtn: document.getElementById("stats-btn"),
  statsModal: document.getElementById("stats-modal"),
  statsCloseBtn: document.getElementById("stats-close-btn"),
  statsSummaryGrid: document.getElementById("stats-summary-grid"),
  statsCalendarGrid: document.getElementById("stats-calendar-grid"),
  statsCalendarMonths: document.getElementById("stats-calendar-months"),
  statsSrSummary: document.getElementById("stats-sr-summary"),
  statsWeeklyList: document.getElementById("stats-weekly-list"),
  statsWeeklySrSummary: document.getElementById("stats-weekly-sr-summary"),
  statsWeeklyShareBtn: document.getElementById("stats-weekly-share-btn"),
  statsProgressionOverview: document.getElementById("stats-progression-overview"),
  statsProgressionAchievements: document.getElementById("stats-progression-achievements"),
  statsProgressionCosmetics: document.getElementById("stats-progression-cosmetics"),
  statsProgressionShareBtn: document.getElementById("stats-progression-share-btn"),
  statsEmpty: document.getElementById("stats-empty"),
  statsEmptyDailyBtn: document.getElementById("stats-empty-daily-btn"),
  helpCloseBtn: document.getElementById("help-close-btn"),
  helpShortcutCopy: document.getElementById("help-shortcut-copy"),
  welcomeCard: document.getElementById("welcome-card"),
  welcomeDismissBtn: document.getElementById("welcome-dismiss-btn"),
  welcomeCreateBtn: document.getElementById("welcome-create-btn"),
  welcomeRejoinBtn: document.getElementById("welcome-rejoin-btn"),
  welcomeHelpBtn: document.getElementById("welcome-help-btn"),
  welcomeCreateLabel: document.getElementById("welcome-create-label"),
  homeDifficultySelect: document.getElementById("home-difficulty-select"),
  dailyChallengeLabel: document.getElementById("daily-challenge-label"),
  homeDailyStreak: document.getElementById("home-daily-streak"),
  homeFriendsStatus: document.getElementById("home-friends-status"),
  welcomeTutorialBtn: document.getElementById("welcome-tutorial-btn"),
  helpTutorialBtn: document.getElementById("help-tutorial-btn"),
  tutorialBubble: document.getElementById("tutorial-bubble"),
  tutorialStepKicker: document.getElementById("tutorial-step-kicker"),
  tutorialTitle: document.getElementById("tutorial-title"),
  tutorialBody: document.getElementById("tutorial-body"),
  tutorialNextBtn: document.getElementById("tutorial-next-btn"),
  tutorialSkipBtn: document.getElementById("tutorial-skip-btn"),
  welcomeModeBanner: document.getElementById("welcome-mode-banner"),
  welcomeModeSteps: document.getElementById("welcome-mode-steps"),
  themeToggleBtn: document.getElementById("theme-toggle-btn"),
  localeToggleBtn: document.getElementById("locale-toggle-btn"),
  settingsMenuBtn: document.getElementById("settings-menu-btn"),
  settingsMenuPanel: document.getElementById("settings-menu-panel"),
  offlineBanner: document.getElementById("offline-banner"),
  offlineText: document.getElementById("offline-text"),
  offlineRetryBtn: document.getElementById("offline-retry-btn"),
  offlineFallbackSoloBtn: document.getElementById("offline-fallback-solo-btn"),
  updateBanner: document.getElementById("update-banner"),
  updateReloadBtn: document.getElementById("update-reload-btn"),
  startTestBtn: document.getElementById("start-test-btn"),
  hostSettingsLabel: document.getElementById("host-settings-label"),
  createTeamSizeLabel: document.getElementById("create-team-size-label"),
  createTeamSizeButtons: [...document.querySelectorAll("[data-create-team-size]")],
  teamSizeLabel: document.getElementById("team-size-label"),
  teamSizeButtons: [...document.querySelectorAll("[data-team-size]")],
  aiModeLabel: document.getElementById("ai-mode-label"),
  aiModeButtons: [...document.querySelectorAll("[data-ai-mode]")],
  allowSpectatorsToggle: document.getElementById("allow-spectators-toggle"),
  spectatorModeLabel: document.getElementById("spectator-mode-label"),
  rematchModeLabel: document.getElementById("rematch-mode-label"),
  rematchModeButtons: [...document.querySelectorAll("[data-rematch-mode]")],
  roomLinkPreview: document.getElementById("room-link-preview"),
  inviteProgressCard: document.getElementById("invite-progress-card"),
  inviteProgressCount: document.getElementById("invite-progress-count"),
  inviteProgressFill: document.getElementById("invite-progress-fill"),
  inviteProgressHint: document.getElementById("invite-progress-hint"),
  connectionIndicator: document.getElementById("connection-indicator"),
  activeRoomCode: document.getElementById("active-room-code"),
  roomLinkHint: document.getElementById("room-link-hint"),
  flashMessage: document.getElementById("flash-message"),
  seatGrid: document.getElementById("seat-grid"),
  roomSubtitle: document.getElementById("room-subtitle"),
  roomHint: document.getElementById("room-hint"),
  occupancyText: document.getElementById("occupancy-text"),
  occupancyFill: document.getElementById("occupancy-fill"),
  gameLayout: document.getElementById("game-layout"),
  turnSubtitle: document.getElementById("turn-subtitle"),
  turnPlayer: document.getElementById("turn-player"),
  turnTeam: document.getElementById("turn-team"),
  turnTeamName: document.getElementById("turn-team-name"),
  turnThinkingTimer: document.getElementById("turn-thinking-timer"),
  lobbyProgressCard: document.getElementById("lobby-progress-card"),
  lobbyProgressCount: document.getElementById("lobby-progress-count"),
  lobbyProgressFill: document.getElementById("lobby-progress-fill"),
  lobbyProgressHint: document.getElementById("lobby-progress-hint"),
  victoryCard: document.getElementById("victory-card"),
  victoryDailyResult: document.getElementById("victory-daily-result"),
  shareDailyBtn: document.getElementById("share-daily-btn"),
  shareModeBtn: document.getElementById("share-mode-btn"),
  saveReplayBtn: document.getElementById("save-replay-btn"),
  viewAnalysisBtn: document.getElementById("view-analysis-btn"),
  replayBtn: document.getElementById("replay-btn"),
  replayModal: document.getElementById("replay-modal"),
  replayCloseBtn: document.getElementById("replay-close-btn"),
  replaySrSummary: document.getElementById("replay-sr-summary"),
  replayPlayerStatus: document.getElementById("replay-player-status"),
  replayPlayerBoard: document.getElementById("replay-player-board"),
  replayPlayerControls: document.getElementById("replay-player-controls"),
  replayPrevBtn: document.getElementById("replay-prev-btn"),
  replayNextBtn: document.getElementById("replay-next-btn"),
  replayStepLabel: document.getElementById("replay-step-label"),
  replayEvalBar: document.getElementById("replay-eval-bar"),
  replayEvalFill: document.getElementById("replay-eval-fill"),
  replayAnalysisSection: document.getElementById("replay-analysis-section"),
  replayAnalysisSummary: document.getElementById("replay-analysis-summary"),
  replayAnalysisMoments: document.getElementById("replay-analysis-moments"),
  replayImportInput: document.getElementById("replay-import-input"),
  replayImportBtn: document.getElementById("replay-import-btn"),
  replayImportFeedback: document.getElementById("replay-import-feedback"),
  replayList: document.getElementById("replay-list"),
  replayEmpty: document.getElementById("replay-empty"),
  dailyBadge: document.getElementById("daily-badge"),
  victoryWinner: document.getElementById("victory-winner"),
  victoryScore: document.getElementById("victory-score"),
  rematchBtn: document.getElementById("rematch-btn"),
  boardPanel: document.querySelector(".board-panel"),
  rematchVoteStatus: document.getElementById("rematch-vote-status"),
  statusMessage: document.getElementById("status-message"),
  scoreRuby: document.getElementById("score-ruby"),
  scoreCobalt: document.getElementById("score-cobalt"),
  spectatorCount: document.getElementById("spectator-count"),
  deckCount: document.getElementById("deck-count"),
  discardCount: document.getElementById("discard-count"),
  discardTopCard: document.getElementById("discard-top-card"),
  discardPileBtn: document.getElementById("discard-pile-btn"),
  deckPileBtn: document.getElementById("deck-pile-btn"),
  handContainer: document.getElementById("hand-container"),
  handCaption: document.getElementById("hand-caption"),
  cancelSelectionBtn: document.getElementById("cancel-selection-btn"),
  discardDeadBtn: document.getElementById("discard-dead-btn"),
  hintBtn: document.getElementById("hint-btn"),
  selectionHint: document.getElementById("selection-hint"),
  logList: document.getElementById("log-list"),
  spectatorSummary: document.getElementById("spectator-summary"),
  spectatorList: document.getElementById("spectator-list"),
  chatLog: document.getElementById("chat-log"),
  chatForm: document.getElementById("chat-form"),
  chatInput: document.getElementById("chat-input"),
  chatSendBtn: document.getElementById("chat-send-btn"),
  chatCharCount: document.getElementById("chat-char-count"),
  chatFeedback: document.getElementById("chat-feedback"),
  emojiButtons: [...document.querySelectorAll("[data-chat-emoji]")],
  chatPhraseButtons: [...document.querySelectorAll("[data-chat-phrase]")],
  historySummary: document.getElementById("history-summary"),
  historyPolicy: document.getElementById("history-policy"),
  historyList: document.getElementById("history-list"),
  clearHistoryBtn: document.getElementById("clear-history-btn"),
  livePolite: document.getElementById("live-polite"),
  liveAssertive: document.getElementById("live-assertive"),
  gatewayPanel: document.getElementById("gateway-panel"),
  gameSettingsBtn: document.getElementById("game-settings-btn"),
  gameSheetCloseBtn: document.getElementById("game-sheet-close-btn"),
  gamePanelsBtn: document.getElementById("game-panels-btn"),
  gamePanelsCloseBtn: document.getElementById("game-panels-close-btn"),
  gameSidePanels: document.getElementById("game-side-panels"),
  sideTabList: document.querySelector("#game-side-panels .side-tabs"),
  sideTabs: [...document.querySelectorAll("#game-side-panels [data-side-tab]")],
  turnSteps: [...document.querySelectorAll("#turn-steps [data-turn-step]")],
  gameToast: document.getElementById("game-toast"),
};

// P3a in-game chrome state (presentation only; see syncGameChrome). Declared up here, next to
// refs, because setFlashMessage() can run during boot before the controller code below.
const gameChrome = { sheetOpen: false, drawerOpen: false, tab: "chat", tabChosen: false, toastTimer: 0, seenChat: 0 };

// Draw the SVG glyph for every static `[data-icon]` slot (top bar, settings popover). State
// toggles below swap glyphs via setToggleIcon so icons never depend on emoji/system fonts.
mountIcons(document);

function setToggleIcon(button, name) {
  setIcon(button?.querySelector(".icon-slot"), name);
}

function announcePolite(message) {
  if (!refs.livePolite || !message) {
    return;
  }
  refs.livePolite.textContent = "";
  window.requestAnimationFrame(() => {
    refs.livePolite.textContent = message;
  });
}

function announceAssertive(message) {
  if (!refs.liveAssertive || !message) {
    return;
  }
  refs.liveAssertive.textContent = "";
  window.requestAnimationFrame(() => {
    refs.liveAssertive.textContent = message;
  });
}

const urlParams = new URLSearchParams(window.location.search);
const urlRoomCode = urlParams.get("room");
const URL_JOIN_ROLE = urlParams.get("role") === "spectator" ? "spectator" : null;
let joinRolePreference = URL_JOIN_ROLE;
let spectatorClosedRecoveryAttempted = false;

function sanitizeRoomCodeCandidate(value) {
  const normalized = normalizeRoomCode(value);
  return ROOM_CODE_PATTERN.test(normalized) ? normalized : "";
}

function normalizeRoomCodeDraft(value = "") {
  if (typeof value !== "string") {
    return "";
  }
  return value
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, MAX_ROOM_CODE_LENGTH);
}

const normalizedUrlRoomCode = sanitizeRoomCodeCandidate(urlRoomCode);
const hasMalformedRoomParam = Boolean(urlRoomCode && !normalizedUrlRoomCode);
if (urlRoomCode && !normalizedUrlRoomCode) {
  const cleanedUrl = new URL(window.location.href);
  cleanedUrl.searchParams.delete("room");
  window.history.replaceState({}, "", cleanedUrl);
  try {
    window.localStorage.removeItem(STORAGE_KEYS.room);
  } catch {
    // ignore: optional persistence only.
  }
}

// Safari private mode and lockdown browsers can throw on any localStorage access. Wrap the two ops
// the rest of the app uses so a denied storage API never turns into a blank-page boot failure.
const safeLocalStorage = {
  get(key) {
    try {
      return globalThis.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      globalThis.localStorage.setItem(key, value);
    } catch {
      // ignore: preferences simply won't persist for this session
    }
  },
  remove(key) {
    try {
      globalThis.localStorage.removeItem(key);
    } catch {
      // ignore
    }
  },
};

function loadDailyResults() {
  try {
    return normalizeDailyResults(JSON.parse(safeLocalStorage.get(STORAGE_KEYS.dailyResults) || "{}"));
  } catch {
    return {};
  }
}

function loadSoloStats() {
  try {
    return normalizeSoloStats(JSON.parse(safeLocalStorage.get(STORAGE_KEYS.soloStats) || "null"));
  } catch {
    return normalizeSoloStats(null);
  }
}

// Stored replays are a saved-list of validated replay records (offline, client-only). The
// stored payload is defensively re-validated on load so a corrupted/foreign entry can never
// reach the replay engine.
function loadProgression() {
  try {
    return normalizeProgression(JSON.parse(safeLocalStorage.get(STORAGE_KEYS.progression) || "null"));
  } catch {
    return normalizeProgression(null);
  }
}

function loadStoredReplays() {
  try {
    const raw = JSON.parse(safeLocalStorage.get(STORAGE_KEYS.replays) || "[]");
    if (!Array.isArray(raw)) return [];
    const entries = [];
    for (const entry of raw) {
      if (!entry || typeof entry !== "object") continue;
      const record = validateReplayRecord(entry.record);
      if (!record) continue;
      entries.push({
        id: typeof entry.id === "string" ? entry.id.slice(0, 64) : `${record.seed}-${entry.savedAt || ""}`,
        savedAt: typeof entry.savedAt === "string" ? entry.savedAt.slice(0, 40) : "",
        label: typeof entry.label === "string" ? entry.label.slice(0, 80) : "",
        record,
      });
      if (entries.length >= MAX_STORED_REPLAYS) break;
    }
    return entries;
  } catch {
    return [];
  }
}

// Normalize the stored puzzle-progress blob to a { [puzzleId]: stars } map, dropping unknown ids
// and clamping stars to 0..3. Defensive: a corrupted/foreign blob yields an empty map.
function normalizePuzzleProgress(raw) {
  const known = new Set(listPuzzles().map((puzzle) => puzzle.id));
  const clean = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [id, stars] of Object.entries(raw)) {
      if (!known.has(id)) continue;
      const value = Math.max(0, Math.min(3, Math.trunc(Number(stars) || 0)));
      if (value > 0) clean[id] = value;
    }
  }
  return clean;
}

function loadPuzzleProgress() {
  try {
    return normalizePuzzleProgress(JSON.parse(safeLocalStorage.get(STORAGE_KEYS.puzzleProgress) || "{}"));
  } catch {
    return {};
  }
}

// Normalize the mode-stats blob: gauntlet best-cleared, survival best-streak, time-attack best
// medal rank. All clamped/defensive. Medal stored as its string tier; a rank map orders them.
const TIME_ATTACK_MEDAL_RANK = { none: 0, bronze: 1, silver: 2, gold: 3 };
function normalizeModeStats(raw) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const clampInt = (value) => Math.max(0, Math.trunc(Number(value) || 0));
  const medal = typeof source.timeAttackBestMedal === "string" && source.timeAttackBestMedal in TIME_ATTACK_MEDAL_RANK
    ? source.timeAttackBestMedal
    : "none";
  const rushMedal = typeof source.puzzleRushBestMedal === "string" && source.puzzleRushBestMedal in TIME_ATTACK_MEDAL_RANK
    ? source.puzzleRushBestMedal
    : "none";
  return {
    gauntletBestCleared: clampInt(source.gauntletBestCleared),
    survivalBestStreak: clampInt(source.survivalBestStreak),
    timeAttackBestMedal: medal,
    puzzleRushBestStars: clampInt(source.puzzleRushBestStars),
    puzzleRushBestMedal: rushMedal,
  };
}

function loadModeStats() {
  try {
    return normalizeModeStats(JSON.parse(safeLocalStorage.get(STORAGE_KEYS.modeStats) || "null"));
  } catch {
    return normalizeModeStats(null);
  }
}

// Parsed once at boot and kept in memory; every write goes through the recorder so the
// render path never touches localStorage/JSON on its hot path.
let dailyResultsCache = loadDailyResults();
let soloStatsCache = loadSoloStats();
let progressionCache = loadProgression();
let storedReplaysCache = loadStoredReplays();
// Offline, client-only solo-content progress: puzzle stars (id -> best-star count 0..3) and mode
// bests (gauntlet best-cleared, survival best-streak, time-attack best-medal). Both are plain
// serializable localStorage blobs, defensively normalized on load. No server / no gameplay unlock.
let puzzleProgressCache = loadPuzzleProgress();
let modeStatsCache = loadModeStats();
// Campaign progress is DERIVED purely from puzzleProgressCache (clearing a chapter = every puzzle
// in its pack solved for 1+ star). We keep a cache of the last computed summary so a finished
// puzzle can detect a NEWLY-cleared chapter / a NEWLY-completed campaign and fire the matching
// achievement + flash exactly once. The derived summary is also persisted (campaignProgress key)
// as a convenience snapshot; the puzzle stars remain the single source of truth.
let campaignProgressCache = computeCampaignProgress(puzzleProgressCache);
persistCampaignProgress();

// Persist the derived campaign summary (a convenience snapshot; recomputed from puzzle stars).
function persistCampaignProgress() {
  try {
    safeLocalStorage.set(
      STORAGE_KEYS.campaignProgress,
      JSON.stringify({ clearedChapters: campaignProgressCache.clearedChapters, completed: campaignProgressCache.completed })
    );
  } catch {
    // ignore: optional persistence only.
  }
}
// The replay record of the most recently finished local game, offered on the victory card.
let pendingReplayToSave = null;
// Saving keeps the finished game's record (the analysis view still needs it) and only hides
// the save button.
let pendingReplaySaved = false;
let lastRecordedLocalMatchNumber = 0;
// The most recent solo-mode result, staged for the mode-specific ko/en share affordance.
let pendingModeShare = null;
// The active solo-mode session context (mode kind + which puzzle/tier), so a finished match can
// be recorded against the right mode and a mode retry re-runs the same content.
let activeModeContext = null;

function readPercentPreference(key, fallback, min = 0, max = 100) {
  const raw = safeLocalStorage.get(key);
  // A missing key is null and Number(null) is 0, which used to turn every first visit into
  // volume 0 / intensity 0: no sound and no vibration at all although both toggles read ON.
  if (raw == null || String(raw).trim() === "") {
    return fallback;
  }
  const numeric = Number(raw);
  if (!Number.isFinite(numeric)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.round(numeric)));
}

function clamp01(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    return fallback;
  }
  return Math.max(0, Math.min(1, n));
}

const STORAGE_JOIN_ROLE = safeLocalStorage.get(STORAGE_KEYS.joinAsSpectator);
if (URL_JOIN_ROLE) {
  safeLocalStorage.set(STORAGE_KEYS.joinAsSpectator, URL_JOIN_ROLE);
} else if (urlRoomCode) {
  // A plain invite (?room= without role=spectator) asks for a player. The role an earlier
  // spectator link stored used to seat this browser as a spectator on every later invite,
  // with the checkbox that could undo it hidden.
  joinRolePreference = "player";
  safeLocalStorage.set(STORAGE_KEYS.joinAsSpectator, "player");
} else if (STORAGE_JOIN_ROLE === "player" || STORAGE_JOIN_ROLE === "spectator") {
  joinRolePreference = STORAGE_JOIN_ROLE;
}

const IS_IOS =
  /iphone|ipad|ipod/i.test(window.navigator.userAgent || "") ||
  (window.navigator.platform === "MacIntel" && window.navigator.maxTouchPoints > 1);

const persistedRoomCode = safeLocalStorage.get(STORAGE_KEYS.room);
const normalizedPersistedRoomCode = sanitizeRoomCodeCandidate(persistedRoomCode);
const initialFlashKey = hasMalformedRoomParam ? "gateway.malformedRoomLink" : "gateway.initialPrompt";
const initialFlashMessage = t(initialFlashKey);
// saveSessionMeta() then persisted those zeros, so every player who never opened the help
// sliders has "0" / "0" stored. Both at exactly 0 is that bug's signature (the sliders are
// separate and each defaults to 70), so restore the defaults once; muting stays on the
// sound / haptics switches, which this does not touch.
if (!safeLocalStorage.get(STORAGE_KEYS.feedbackLevelsRepaired)) {
  if (safeLocalStorage.get(STORAGE_KEYS.soundVolume) === "0" && safeLocalStorage.get(STORAGE_KEYS.hapticsIntensity) === "0") {
    safeLocalStorage.remove(STORAGE_KEYS.soundVolume);
    safeLocalStorage.remove(STORAGE_KEYS.hapticsIntensity);
  }
  safeLocalStorage.set(STORAGE_KEYS.feedbackLevelsRepaired, "true");
}
const startupFeedbackSettings = {
  soundVolume: readPercentPreference(STORAGE_KEYS.soundVolume, 70),
  hapticsIntensity: readPercentPreference(STORAGE_KEYS.hapticsIntensity, 70),
};

const HISTORY_RENDER_LIMIT = 8;
const DEFAULT_MAX_MATCH_HISTORY = 12;

const clientState = {
  socket: null,
  socketReady: false,
  localMode: false,
  dailyChallenge: null,
  // Quick-match queue client state (FEAT-004, Axis C). quickMatchQueued flips true between
  // queue_join and match_found (or leave); quickMatchStatus mirrors the latest server
  // queue_status payload for the gateway readout. In-memory only; server-only enhancement.
  quickMatchQueued: false,
  quickMatchStatus: null,
  sessionId: safeLocalStorage.get(STORAGE_KEYS.session) || "",
  roomCode: isOfflineOnlyRuntime() ? "" : sanitizeRoomCodeCandidate(normalizedUrlRoomCode || persistedRoomCode || ""),
  isHost: false,
  lastName: safeLocalStorage.get(STORAGE_KEYS.name) || "",
  seats: [],
  roomPhase: "idle",
  yourRole: "none",
  yourSeatIndex: null,
  teamSize: 3,
  requiredPlayers: 6,
  occupiedSeats: 0,
  preferredTeamSize: normalizeTeamSize(
    safeLocalStorage.get(STORAGE_KEYS.preferredTeamSize) ||
      // First-time mobile visitors default to 1v1 because solo pair play is the dominant mobile scenario.
      (window.matchMedia?.("(max-width: 680px)").matches ? 1 : 3)
  ),
  spectatorCount: 0,
  spectators: [],
  allowSpectators: true,
  botThinkingSeatIndex: null,
  botThinkingObservedSeatIndex: null,
  botThinkingStartedAt: 0,
  botThinkingTickerId: null,
  botDifficulty: normalizeBotDifficulty(safeLocalStorage.get(STORAGE_KEYS.preferredBotDifficulty)),
  // Solo: a difficulty picked mid-game is kept for the next game (changing the bot mid-game
  // would also make the saved replay disagree with the moves it re-simulates).
  soloNextDifficulty: null,
  rematchMode: "all",
  rematchVoteSeatIndexes: [],
  rematchRequiredVotes: 0,
  matchHistory: [],
  maxMatchHistory: DEFAULT_MAX_MATCH_HISTORY,
  chatMessages: [],
  game: null,
  pendingStep: null,
  selectedCardId: null,
  keyboardHandIndex: 0,
  legalTargets: [],
  keyboardBoardIndex: 0,
  chatLastSentAt: 0,
  chatLastMessage: "",
  chatCooldownUntil: 0,
  chatCooldownTimer: null,
  chatFeedbackTimer: null,
  flashMessage: initialFlashMessage,
  reconnectAttempted: false,
  autoJoinAttempted: false,
  sessionTakenOver: false,
  audioMuted: safeLocalStorage.get(STORAGE_KEYS.soundMuted) === "true",
  hapticsMuted: safeLocalStorage.get(STORAGE_KEYS.hapticsMuted) === "true",
  soundVolume: startupFeedbackSettings.soundVolume,
  hapticsIntensity: startupFeedbackSettings.hapticsIntensity,
  turnNotificationsEnabled: safeLocalStorage.get(STORAGE_KEYS.turnNotifications) === "true",
  deferredInstallPrompt: null,
  // The manifest asks for minimal-ui before standalone, so an installed app can run in either.
  appInstalled:
    window.matchMedia?.("(display-mode: standalone), (display-mode: minimal-ui), (display-mode: fullscreen)").matches ||
    window.navigator.standalone === true,
  chipPlacementAnim: null,
  chipRemovalAnim: null,
  sequenceCascade: null,
  victoryWash: null,
  reconnectTimer: null,
  reconnectAttempts: 0,
  reconnectPaused: false,
  reconnectDelayMs: 0,
  reconnectCountdownTimer: null,
  reconnectCountdownDeadline: 0,
};

function pruneOfflineRuntimeRecoveredState() {
  if (!isOfflineOnlyRuntime()) {
    return;
  }
  if (!clientState.roomCode && !clientState.sessionId) {
    return;
  }
  clientState.roomCode = "";
  clientState.roomPhase = "idle";
  clientState.yourRole = "none";
  clientState.yourSeatIndex = null;
  clientState.sessionId = "";
  clientState.occupiedSeats = 0;
  clientState.spectatorCount = 0;
  clientState.spectators = [];
  clientState.allowSpectators = true;
  clientState.botThinkingSeatIndex = null;
  clientState.botThinkingObservedSeatIndex = null;
  clientState.botThinkingStartedAt = 0;
  if (clientState.botThinkingTickerId) {
    window.clearInterval(clientState.botThinkingTickerId);
    clientState.botThinkingTickerId = null;
  }
  if (refs.turnThinkingTimer) {
    refs.turnThinkingTimer.hidden = true;
    refs.turnThinkingTimer.textContent = "";
  }
  clientState.rematchMode = "all";
  clientState.rematchVoteSeatIndexes = [];
  clientState.rematchRequiredVotes = 0;
  clientState.matchHistory = [];
  clientState.maxMatchHistory = DEFAULT_MAX_MATCH_HISTORY;
  clientState.chatMessages = [];
  clientState.game = null;
  clientState.pendingStep = null;
  safeLocalStorage.remove(STORAGE_KEYS.room);
  safeLocalStorage.remove(STORAGE_KEYS.session);
  if (refs.createName) {
    refs.createName.value = normalizePlayerName(refs.createName.value || clientState.lastName || "");
  }
  if (refs.joinCode) {
    refs.joinCode.value = "";
  }
  if (refs.joinName) {
    refs.joinName.value = "";
  }
  clientState.reconnectAttempts = 0;
  clientState.reconnectPaused = false;
  clearReconnectCountdownTimer();
  hideOfflineBanner();
  setFlashMessage(t("conn.staticSessionCleared"));
}

const CHAT_MAX_LENGTH = 140;
const CHAT_COOLDOWN_MS = 600;
const CHAT_REPEAT_COOLDOWN_MS = CHAT_COOLDOWN_MS * 2;
const CHAT_FEEDBACK_MS = 2800;

const CHIP_PLACE_ANIM_MS = 420;
const CHIP_REMOVE_ANIM_MS = 440;
// Sequence-completion cascade: cells light up progressively, line sweep travels c1→c5,
// board border pulses gold. Long enough that the player parses what just happened, short
// enough that play resumes within one breath of the bot/teammate's next move.
const SEQUENCE_CASCADE_MS = 1200;
// Victory wash: longer than the sequence cascade because match conclusion is a one-time
// climactic moment — the fan-out + sweep + fade-out reads better if it occupies a full
// breath instead of being clipped by the next UI state (rematch card appearing).
const VICTORY_WASH_MS = 2000;
const TARGET_PULSE_ANIM_MS = 1100;
const CARD_FLIGHT_MS = 760;
// Fast-play tempo (quality roadmap P1.4): when the player chains actions quickly, the
// transition animations (card flight, chip place/remove) compress so the game never
// feels slower than the player. The tempo is decided by the gap BETWEEN successive
// player actions — never by the action itself — and decays back to relaxed pacing
// shortly after the chain stops. Major-state celebrations (sequence cascade, victory
// wash) and the continuous target pulse stay full length because they explain state,
// and prefers-reduced-motion keeps bypassing all of these animations entirely.
const FAST_PLAY_WINDOW_MS = 1600;
const FAST_PLAY_TEMPO = 0.55;
let lastTempoActionAt = Number.NEGATIVE_INFINITY;
let previousActionGapMs = Number.POSITIVE_INFINITY;
let lastFlightDurationMs = 0;
let lastChipPlaceDurationMs = 0;
let lastChipRemoveDurationMs = 0;

function markPlayerActionTempo() {
  const now = performance.now();
  previousActionGapMs = now - lastTempoActionAt;
  lastTempoActionAt = now;
}

function animationTempo() {
  // Animations launch in the same task as the action that caused them, but handler code
  // order differs: some paths mark the action before launching the animation, others
  // after. Make the judgement order-immune: if the mark already happened in this task
  // (sub-50ms ago — far below any human double-action), judge by the recorded gap
  // between the last two actions; otherwise judge by the time since the previous action.
  const sinceLastAction = performance.now() - lastTempoActionAt;
  const effectiveGapMs = sinceLastAction < 50 ? previousActionGapMs : sinceLastAction;
  return effectiveGapMs < FAST_PLAY_WINDOW_MS ? FAST_PLAY_TEMPO : 1;
}
let chipAnimFrameId = null;
let targetPulseFrameId = null;

// Bind the render-orchestration slice (client/board-render.js) to its shared references
// once, now that clientState, the singleton canvas/ctx, the animation timing constants,
// and the hoisted peer helpers (selectedCard/isYourTurn/scheduleTargetPulseFrame) are all
// in scope. Object references (canvas/ctx/clientState) are passed live so mutations stay
// visible; the timing constants are primitives that never change after this point. Mirrors
// the single bindBoardPaintContext() binding point — see board-render.js header.
bindBoardRenderContext({
  canvas,
  ctx,
  clientState,
  selectedCard,
  isYourTurn,
  scheduleTargetPulseFrame,
  isCompactBoard: () => boardIsCompact,
  constants: {
    CHIP_PLACE_ANIM_MS,
    CHIP_REMOVE_ANIM_MS,
    SEQUENCE_CASCADE_MS,
    VICTORY_WASH_MS,
    TARGET_PULSE_ANIM_MS,
  },
});

let audioContext = null;
let mediaFeedbackUnlocked = false;
let lastJackFeedback = { key: "", at: 0 };
let localSoloRuntime = null;

// Localised via i18n t() at call time so a locale toggle re-renders these labels. Kept as a
// function (not a frozen object) because t() resolves against the active locale each call.
function botModeLabel(mode) {
  const key = { easy: "bot.easy", smart: "bot.smart", aggressive: "bot.aggressive", master: "bot.master", grandmaster: "bot.grandmaster", legend: "bot.legend" }[mode];
  return key ? t(key) : t("bot.smart");
}

// Getters (like TEAM_LABELS below) so every read follows the active locale.
const REMATCH_MODE_LABELS = {
  get all() {
    return t("host.rematchAll");
  },
  get host() {
    return t("host.rematchHost");
  },
};

const TEAM_SIZE_LABELS = {
  get 1() {
    return t("match.size.1");
  },
  get 2() {
    return t("match.size.2");
  },
  get 3() {
    return t("match.size.3");
  },
};

// Getters so every read follows the active locale (EN mode used to show 루비 팀 / 코발트 팀).
const TEAM_LABELS = {
  get A() {
    return t("status.rubyTeam");
  },
  get B() {
    return t("status.cobaltTeam");
  },
};

// Stops the "생각 중 N초" ticker only. syncBotThinkingTimer() used to call the full clear below,
// which also nulled the botThinkingSeatIndex the snapshot had just set — so the thinking timer,
// the banner dots, body[data-ai="thinking"] and the thinking sound never appeared at all.
function stopBotThinkingTicker() {
  if (clientState.botThinkingTickerId) {
    window.clearInterval(clientState.botThinkingTickerId);
    clientState.botThinkingTickerId = null;
  }
  clientState.botThinkingObservedSeatIndex = null;
  clientState.botThinkingStartedAt = 0;
  if (refs.turnThinkingTimer) {
    refs.turnThinkingTimer.textContent = "";
    refs.turnThinkingTimer.hidden = true;
  }
}

function clearBotThinkingTimer() {
  stopBotThinkingTicker();
  clientState.botThinkingSeatIndex = null;
}

function updateBotThinkingTimer() {
  if (!refs.turnThinkingTimer || clientState.botThinkingSeatIndex == null) {
    stopBotThinkingTicker();
    return;
  }
  const elapsedMs = Date.now() - (clientState.botThinkingStartedAt || Date.now());
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
  refs.turnThinkingTimer.hidden = false;
  refs.turnThinkingTimer.textContent = t("turn.thinkingSeconds", { seconds });
}

function syncBotThinkingTimer(nextSeatIndex) {
  const currentSeat = Number.isFinite(Number(nextSeatIndex)) ? Math.trunc(Number(nextSeatIndex)) : null;
  if (currentSeat == null) {
    clearBotThinkingTimer();
    return;
  }

  if (clientState.botThinkingObservedSeatIndex !== currentSeat) {
    stopBotThinkingTicker();
    clientState.botThinkingObservedSeatIndex = currentSeat;
    clientState.botThinkingStartedAt = Date.now();
    updateBotThinkingTimer();
    clientState.botThinkingTickerId = window.setInterval(updateBotThinkingTimer, 1000);
  } else {
    updateBotThinkingTimer();
  }
}

if (clientState.lastName) {
  refs.createName.value = clientState.lastName;
  refs.joinName.value = clientState.lastName;
}

// index.html authors value="플레이어", the Korean default name. A field still holding a default
// name ("플레이어" / "Player") follows the active locale, unless a custom name is saved (every
// field then holds that name or one the player typed). Korean leaves a saved default name in
// place, as before the English copy existed; English replaces a saved "플레이어".
const DEFAULT_PLAYER_NAMES = new Set(LOCALES.map((locale) => catalog[locale]["player.defaultName"]));
function syncDefaultPlayerNames() {
  const savedName = clientState.lastName;
  if (savedName && !DEFAULT_PLAYER_NAMES.has(savedName)) return;
  for (const input of [refs.createName, refs.joinName]) {
    const value = input?.value.trim();
    if (!value || !DEFAULT_PLAYER_NAMES.has(value)) continue;
    if (activeLocale() === "ko" && value === savedName) continue;
    input.value = t("player.defaultName");
  }
}
syncDefaultPlayerNames();
if (clientState.roomCode) {
  refs.joinCode.value = clientState.roomCode;
}
if (refs.joinAsSpectator) {
  refs.joinAsSpectator.checked = joinRolePreference === "spectator";
}

function resolveJoinRole() {
  return joinRolePreference === "spectator" ? "spectator" : "player";
}

function setJoinRolePreference(role) {
  joinRolePreference = role === "spectator" ? "spectator" : "player";
  if (refs.joinAsSpectator) {
    refs.joinAsSpectator.checked = joinRolePreference === "spectator";
  }
  safeLocalStorage.set(STORAGE_KEYS.joinAsSpectator, joinRolePreference);
}

function normalizeRoomCode(value) {
  const raw = String(value || "")
    .normalize("NFKC")
    .trim();
  if (!raw) {
    return "";
  }
  const inviteQuery = raw.match(/[?&](?:room|code)=([A-Za-z0-9]{4,6})/i);
  if (inviteQuery?.[1]) {
    return inviteQuery[1].toUpperCase();
  }
  const codeMatch = raw.match(/[A-Za-z0-9]{4,6}/g);
  if (codeMatch?.length) {
    return codeMatch[codeMatch.length - 1].toUpperCase();
  }
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 6);
}

function focusInviteJoinForm() {
  if (!refs.joinName) {
    return false;
  }
  if (refs.joinCode) {
    const joined = normalizeRoomCode(refs.joinCode.value || "");
    if (!joined) {
      refs.joinCode.value = clientState.roomCode || "";
    }
  }
  try {
    refs.joinName.focus();
    if (typeof refs.joinName.setSelectionRange === "function") {
      refs.joinName.setSelectionRange(0, refs.joinName.value.length);
    }
  } catch {
    return false;
  }
  return true;
}

function sanitizePlayerName(value) {
  return sanitizeName(value, 20).replace(/\s+/g, " ");
}

function normalizePlayerName(value) {
  const normalized = sanitizePlayerName(value);
  return normalized || t("player.defaultName");
}

function normalizeTeamSize(value) {
  const teamSize = Number(value);
  return [1, 2, 3].includes(teamSize) ? teamSize : 3;
}

function normalizeBotDifficulty(value) {
  return value === "easy" || value === "aggressive" || value === "master" || value === "grandmaster" || value === "legend" ? value : "smart";
}

function asSafeArray(value) {
  return Array.isArray(value) ? value : [];
}

function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function clampInt(value, fallback, min = Number.NEGATIVE_INFINITY, max = Number.POSITIVE_INFINITY) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return fallback;
  }
  const integer = Math.trunc(numeric);
  if (integer < min || integer > max) {
    return fallback;
  }
  return integer;
}

function trimText(value, maxLength = 40) {
  if (typeof value !== "string") {
    return "";
  }
  const normalized = value.trim();
  return normalized.length > maxLength ? `${normalized.slice(0, maxLength)}` : normalized;
}

function normalizeRematchMode(value) {
  return value === "host" ? "host" : "all";
}

function normalizeSeat(raw, fallbackSeatIndex = 0) {
  const source = asObject(raw) || {};
  const seatIndex = clampInt(source.seatIndex, fallbackSeatIndex, 0, 9999);
  const team = source.team === "B" ? "B" : seatIndex % 2 === 0 ? "A" : "B";
  return {
    seatIndex,
    team,
    teamName: trimText(source.teamName || TEAM_LABELS[team], 12),
    name: trimText(source.name || "", 20) || "",
    occupied: Boolean(source.occupied),
    connected: Boolean(source.connected),
    isBot: Boolean(source.isBot),
    handCount: Math.max(0, clampInt(source.handCount, 0, 0, 10_000)),
  };
}

function normalizeSeats(rawSeats, fallbackCount = 0) {
  const seats = asSafeArray(rawSeats);
  if (seats.length === 0) {
    return [];
  }
  return seats.slice(0, Math.max(fallbackCount, seats.length)).map((seat, index) => normalizeSeat(seat, index));
}

function normalizeSpectators(rawSpectators) {
  const spectators = asSafeArray(rawSpectators);
  return spectators.map((entry, index) => {
    const source = asObject(entry) || {};
    return {
      connected: source.connected !== false,
      name: trimText(source.name || t("spectators.fallbackName", { n: index + 1 }), 20) || t("spectators.fallbackName", { n: index + 1 }),
      joinedAt: typeof source.joinedAt === "string" ? source.joinedAt : "",
    };
  });
}

function normalizeChatMessages(rawMessages) {
  const messages = asSafeArray(rawMessages);
  return messages
    .map((entry, index) => {
      if (typeof entry === "string") {
        return { author: t("spectators.fallbackName", { n: index + 1 }), text: entry.slice(0, CHAT_MAX_LENGTH) };
      }
      if (!asObject(entry)) {
        return null;
      }
      return {
        author: trimText(entry.author || t("spectators.fallbackName", { n: index + 1 }), 20) || t("spectators.unnamed"),
        text: trimText(entry.text || "", CHAT_MAX_LENGTH),
      };
    })
    .filter(Boolean);
}

function normalizeCard(rawCard) {
  if (!asObject(rawCard)) {
    return null;
  }
  const rawId = rawCard.id;
  const numericId = Number(rawId);
  return {
    id: Number.isFinite(numericId) ? Math.trunc(numericId) : String(rawId || ""),
    rank: trimText(rawCard.rank || "", 4),
    suit: trimText(rawCard.suit || "", 4),
    label: trimText(rawCard.label || "", 8),
    isRed: Boolean(rawCard.isRed),
    action: rawCard.action || "normal",
  };
}

function normalizeBoardCell(rawCell, fallbackId = 0) {
  const source = asObject(rawCell) || {};
  const id = clampInt(source.id, fallbackId, 0, BOARD_SIZE * BOARD_SIZE - 1);
  const row = Number.isFinite(Number(source.row))
    ? Math.min(Math.max(Math.trunc(Number(source.row)), 0), BOARD_SIZE - 1)
    : Math.floor(id / BOARD_SIZE);
  const col = Number.isFinite(Number(source.col))
    ? Math.min(Math.max(Math.trunc(Number(source.col)), 0), BOARD_SIZE - 1)
    : id % BOARD_SIZE;
  return {
    id,
    row,
    col,
    label:
      typeof source.label === "string" && source.label.trim().length > 0
        ? source.label.trim().slice(0, 12)
        : `${row + 1}-${col + 1}`,
    corner: Boolean(source.corner),
    chip: source.chip === "A" || source.chip === "B" ? source.chip : null,
    seqCount: clampInt(source.seqCount, 0, 0, 10),
    locked: Boolean(source.locked),
  };
}

function normalizeBoard(rawBoard) {
  const source = asSafeArray(rawBoard);
  const boardSize = BOARD_SIZE * BOARD_SIZE;
  const size = Math.min(Math.max(source.length, boardSize > 0 ? boardSize : 0), boardSize || source.length);
  const board = [];
  for (let id = 0; id < Math.max(boardSize, size); id += 1) {
    board.push(normalizeBoardCell(source[id], id));
  }
  return board;
}

function normalizeGamePlayer(rawPlayer, fallbackSeatIndex = 0) {
  const source = asObject(rawPlayer) || {};
  const seatIndex = clampInt(source.seatIndex, fallbackSeatIndex, 0, BOARD_SIZE * BOARD_SIZE - 1);
  const team = source.team === "B" ? "B" : seatIndex % 2 === 0 ? "A" : "B";
  return {
    seatIndex,
    name: trimText(source.name || `Player ${seatIndex + 1}`, 20),
    team,
    handCount: Math.max(0, clampInt(source.handCount, 0, 0, 52)),
  };
}

function normalizeSequences(rawSequences) {
  const source = asObject(rawSequences) || {};
  return {
    A: asSafeArray(source.A).map((sequence) => ({
      key: trimText(sequence?.key, 32),
      cells: asSafeArray(sequence?.cells).filter((cellId) => Number.isFinite(Number(cellId))),
    })),
    B: asSafeArray(source.B).map((sequence) => ({
      key: trimText(sequence?.key, 32),
      cells: asSafeArray(sequence?.cells).filter((cellId) => Number.isFinite(Number(cellId))),
    })),
  };
}

function normalizeGameSnapshot(rawGame) {
  const source = asObject(rawGame);
  if (!source) {
    return null;
  }
  const board = normalizeBoard(source.board);
  const players = asSafeArray(source.players).map((player, index) => normalizeGamePlayer(player, index));
  return {
    phase: trimText(source.phase, 20) || "lobby",
    winner: source.winner === "A" || source.winner === "B" ? source.winner : null,
    // `!= null` first: Number(null) is 0, which marked the top-left corner as the "last move"
    // before anything was placed.
    lastPlacedCellId:
      source.lastPlacedCellId != null && Number.isFinite(Number(source.lastPlacedCellId))
        ? Math.trunc(Number(source.lastPlacedCellId))
        : null,
    currentPlayerIndex: Number.isFinite(Number(source.currentPlayerIndex))
      ? Math.trunc(Number(source.currentPlayerIndex))
      : null,
    currentSeatIndex: Number.isFinite(Number(source.currentSeatIndex))
      ? Math.trunc(Number(source.currentSeatIndex))
      : null,
    scores: {
      A: Math.max(0, Math.round(Number(source.scores?.A) || 0)),
      B: Math.max(0, Math.round(Number(source.scores?.B) || 0)),
    },
    deckCount: Math.max(0, Math.trunc(Number(source.deckCount) || 0)),
    discardCount: Math.max(0, Math.trunc(Number(source.discardCount) || 0)),
    discardTopCard: normalizeCard(source.discardTopCard),
    pendingStep: asObject(source.pendingStep)
      ? { ...source.pendingStep }
      : null,
    logs: asSafeArray(source.logs)
      .map((entry) => (typeof entry === "string" ? entry.slice(0, 180) : ""))
      .filter(Boolean),
    board,
    players,
    sequences: normalizeSequences(source.sequences),
    yourHand: asSafeArray(source.yourHand).map((card, index) => normalizeCard(card) || { id: `fallback-card-${index}` }),
  };
}

function normalizeRematchVoteSeatIndexes(rawIndexes) {
  return asSafeArray(rawIndexes).map((index) => clampInt(index, -1, 0, 9999)).filter((index) => index >= 0);
}

function requiredPlayerCount() {
  return clientState.requiredPlayers || clientState.seats.length || clientState.teamSize * 2 || 6;
}

function occupiedSeatCount() {
  return clientState.occupiedSeats ?? clientState.seats.filter((seat) => seat.occupied).length;
}

function displayTeamSize() {
  return clientState.roomCode ? normalizeTeamSize(clientState.teamSize) : normalizeTeamSize(clientState.preferredTeamSize);
}

function displayRequiredPlayerCount() {
  return clientState.roomCode ? requiredPlayerCount() : displayTeamSize() * 2;
}

function seatIndexesForTeam(team, count = displayRequiredPlayerCount()) {
  const start = team === "A" ? 0 : 1;
  const indexes = [];
  for (let index = start; index < count; index += 2) {
    indexes.push(index + 1);
  }
  return indexes;
}

function saveSessionMeta() {
  if (clientState.sessionId) {
    safeLocalStorage.set(STORAGE_KEYS.session, clientState.sessionId);
  }
  if (clientState.roomCode && !clientState.localMode) {
    safeLocalStorage.set(STORAGE_KEYS.room, clientState.roomCode);
  } else {
    safeLocalStorage.remove(STORAGE_KEYS.room);
  }
  if (clientState.lastName) {
    safeLocalStorage.set(STORAGE_KEYS.name, clientState.lastName);
  }
  safeLocalStorage.set(STORAGE_KEYS.preferredTeamSize, String(clientState.preferredTeamSize));
  safeLocalStorage.set(STORAGE_KEYS.preferredBotDifficulty, String(clientState.botDifficulty || "smart"));
  safeLocalStorage.set(STORAGE_KEYS.soundVolume, String(clientState.soundVolume));
  safeLocalStorage.set(STORAGE_KEYS.hapticsIntensity, String(clientState.hapticsIntensity));
}

function isVibrationSupported() {
  return "vibrate" in navigator && typeof navigator.vibrate === "function";
}

function ensureMediaFeedbackUnlocked() {
  if (mediaFeedbackUnlocked) {
    return;
  }
  mediaFeedbackUnlocked = true;
  if (!clientState.audioMuted) {
    ensureAudioContext();
  }
}

function setFlashMessage(message) {
  const changed = message !== clientState.flashMessage;
  clientState.flashMessage = message;
  if (changed) {
    showGameToast(message);
  }
  refs.flashMessage.textContent = message;
  syncFlashIdle();
}

// The boot-time prompt is redundant on the home screen (the hero already says what to do), so
// the home layout hides the flash line until a real message arrives. Presentation-only flag.
// Boot-time prompts only: the initial gateway prompt and the static-host notice from
// client/net-client.js (the home's "친구와 플레이" line already says the same thing).
// Boot prompts are resolved per call: they were set in whichever locale was active.
const IDLE_FLASH_KEYS = [initialFlashKey, "conn.staticHostNotice"];
function isIdleFlashMessage(message) {
  return message === initialFlashMessage || IDLE_FLASH_KEYS.some((key) => message === t(key));
}

// A locale toggle repaints a boot prompt that is still showing (it never went through render's
// t() calls); any other flash keeps its text until the next message.
function retranslateIdleFlash() {
  const key = IDLE_FLASH_KEYS.find((candidate) => LOCALES.some((locale) => catalog[locale][candidate] === clientState.flashMessage));
  if (key) {
    clientState.flashMessage = t(key);
  }
}

function syncFlashIdle() {
  refs.flashMessage.dataset.idle = String(isIdleFlashMessage(clientState.flashMessage));
}

function updateSoundButton() {
  setToggleIcon(refs.soundToggleBtn, clientState.audioMuted ? "speakerOff" : "speaker");
  refs.soundToggleBtn.setAttribute("aria-pressed", String(!clientState.audioMuted));
  // A toggle with aria-pressed names the setting, not the action ("사운드 끄기" while pressed
  // read as "sound off, on"), and it is translated like the theme switch.
  refs.soundToggleBtn.setAttribute("aria-label", t("settings.sound"));
  refs.soundToggleBtn.title = t("settings.sound");
}

function updateFeedbackControls() {
  if (refs.soundVolumeSlider) {
    refs.soundVolumeSlider.value = String(clientState.soundVolume);
  }
  if (refs.soundVolumeValue) {
    refs.soundVolumeValue.textContent = `${clientState.soundVolume}%`;
  }
  if (refs.hapticIntensitySlider) {
    refs.hapticIntensitySlider.value = String(clientState.hapticsIntensity);
    refs.hapticIntensitySlider.disabled = !isVibrationSupported();
  }
  if (refs.hapticIntensityValue) {
    refs.hapticIntensityValue.textContent = `${clientState.hapticsIntensity}%`;
  }

  if (refs.hapticSupportNote) {
    const isSupported = isVibrationSupported();
    refs.hapticSupportNote.hidden = isSupported;
    refs.hapticSupportNote.textContent = isSupported
      ? ""
      : t("help.hapticUnsupported");
  }
}

function attachMediaUnlockListeners() {
  const events = ["pointerdown", "keydown", "mousedown", "touchstart"]; 
  const handler = () => {
    ensureMediaFeedbackUnlocked();
    for (const eventName of events) {
      document.removeEventListener(eventName, handler);
    }
  };
  for (const eventName of events) {
    document.addEventListener(eventName, handler, { capture: true, passive: true });
  }
}

function notificationsSupported() {
  return "Notification" in window;
}

// Watch for the user revoking notification permission via browser settings while the page
// is open. Without this, our toggle button would still display "active" until the next
// other render. The Permissions API is the standard way to subscribe.
let notificationPermissionStatus = null;
async function watchNotificationPermission() {
  if (!navigator.permissions || typeof navigator.permissions.query !== "function") return;
  try {
    notificationPermissionStatus = await navigator.permissions.query({ name: "notifications" });
    notificationPermissionStatus.addEventListener("change", () => {
      // If the user revoked permission, also drop the local opt-in so the next render shows
      // the "off" state. They can re-enable from the button.
      if (notificationPermissionStatus.state !== "granted") {
        clientState.turnNotificationsEnabled = false;
        safeLocalStorage.set(STORAGE_KEYS.turnNotifications, "false");
      }
      updateNotificationButton();
    });
  } catch {
    // Some browsers reject the Notification permission name; fall back to button-on-render.
  }
}

function updateNotificationButton() {
  const supported = notificationsSupported();
  const permission = supported ? window.Notification.permission : "unsupported";
  const active = supported && permission === "granted" && clientState.turnNotificationsEnabled;
  refs.notificationToggleBtn.hidden = !supported;
  refs.notificationToggleBtn.disabled = !supported || permission === "denied";
  refs.notificationToggleBtn.setAttribute("aria-pressed", String(active));
  refs.notificationToggleBtn.setAttribute("aria-label", t("settings.notifications"));
  refs.notificationToggleBtn.title = t("settings.notifications");
}

async function toggleTurnNotifications() {
  if (!notificationsSupported()) {
    setFlashMessage(t("notify.unsupported"));
    updateNotificationButton();
    return;
  }

  if (clientState.turnNotificationsEnabled && window.Notification.permission === "granted") {
    clientState.turnNotificationsEnabled = false;
    safeLocalStorage.set(STORAGE_KEYS.turnNotifications, "false");
    setFlashMessage(t("notify.disabled"));
    updateNotificationButton();
    return;
  }

  if (window.Notification.permission === "denied") {
    clientState.turnNotificationsEnabled = false;
    safeLocalStorage.set(STORAGE_KEYS.turnNotifications, "false");
    setFlashMessage(t("notify.blocked"));
    updateNotificationButton();
    return;
  }

  const permission =
    window.Notification.permission === "granted" ? "granted" : await window.Notification.requestPermission();
  clientState.turnNotificationsEnabled = permission === "granted";
  safeLocalStorage.set(STORAGE_KEYS.turnNotifications, String(clientState.turnNotificationsEnabled));
  setFlashMessage(
    clientState.turnNotificationsEnabled
      ? t("notify.enabled")
      : t("notify.denied")
  );
  updateNotificationButton();
}

function updateInstallButton() {
  const canPrompt = Boolean(clientState.deferredInstallPrompt) && !clientState.appInstalled;
  const canShowManualHelp = IS_IOS && !clientState.appInstalled;
  const canInstall = canPrompt || canShowManualHelp;
  refs.installAppBtn.hidden = !canInstall;
  refs.installAppBtn.disabled = !canInstall;
  refs.installAppBtn.title = canPrompt ? t("topbar.install.title") : t("topbar.install.ios.title");
  refs.installAppBtn.setAttribute(
    "aria-label",
    canPrompt ? t("topbar.install.aria") : t("topbar.install.ios.aria")
  );
}

async function installApp() {
  if (!clientState.deferredInstallPrompt) {
    if (IS_IOS && !clientState.appInstalled) {
      setFlashMessage(t("install.iosHint"));
      announcePolite(t("install.iosAnnounce"));
      render();
    }
    return;
  }

  const promptEvent = clientState.deferredInstallPrompt;
  clientState.deferredInstallPrompt = null;
  updateInstallButton();
  promptEvent.prompt();
  const choice = await promptEvent.userChoice.catch(() => null);
  if (choice?.outcome === "accepted") {
    clientState.appInstalled = true;
    setFlashMessage(t("install.done"));
    playSound("sequence");
  } else {
    setFlashMessage(t("install.later"));
  }
  render();
}

function updateCreateTeamSizeButtons() {
  const activeSize = normalizeTeamSize(clientState.preferredTeamSize);
  refs.createTeamSizeLabel.textContent = TEAM_SIZE_LABELS[activeSize] || TEAM_SIZE_LABELS[3];
  for (const button of refs.createTeamSizeButtons) {
    const isActive = Number(button.dataset.createTeamSize) === activeSize;
    button.setAttribute("aria-pressed", String(isActive));
  }
}

function updateTeamSizeButtons() {
  const activeSize = normalizeTeamSize(clientState.teamSize);
  refs.teamSizeLabel.textContent = TEAM_SIZE_LABELS[activeSize] || TEAM_SIZE_LABELS[3];
  const canEdit = isHost() && !clientState.localMode && clientState.roomPhase === "lobby";
  for (const button of refs.teamSizeButtons) {
    const isActive = Number(button.dataset.teamSize) === activeSize;
    button.setAttribute("aria-pressed", String(isActive));
    button.disabled = !canEdit;
  }
}

function updateAiModeButtons() {
  const activeMode = clientState.botDifficulty || "smart";
  const nextMode = clientState.localMode ? clientState.soloNextDifficulty : null;
  refs.aiModeLabel.textContent = nextMode
    ? t("solo.difficultyNextLabel", { current: botModeLabel(activeMode), next: botModeLabel(nextMode) })
    : botModeLabel(activeMode);
  // Local solo has no host (isHost() is false there), so these were always disabled in solo.
  const editable = clientState.localMode ? canChangeSoloDifficulty() : isHost();
  for (const button of refs.aiModeButtons) {
    const isActive = button.dataset.aiMode === (nextMode || activeMode);
    button.setAttribute("aria-pressed", String(isActive));
    button.disabled = !editable;
  }
}

// Plain solo games only: the daily challenge, the tutorial and every puzzle / mode run fix the
// bot level on purpose.
function canChangeSoloDifficulty() {
  return Boolean(clientState.localMode && !clientState.dailyChallenge && !activeModeContext && localSoloRuntime?.tutorial !== true);
}

function isHost() {
  return Boolean(clientState.roomCode && clientState.isHost);
}

function updateHostSettingsControls() {
  const host = isHost() && !clientState.localMode;
  refs.hostSettingsLabel.textContent = clientState.localMode ? t("turn.solo") : host ? t("host.label.host") : t("host.locked");
  updateTeamSizeButtons();
  refs.allowSpectatorsToggle.checked = clientState.allowSpectators !== false;
  refs.allowSpectatorsToggle.disabled = !host;
  refs.spectatorModeLabel.textContent = clientState.allowSpectators === false ? t("host.spectatorClosed") : t("host.spectatorOpen");
  refs.rematchModeLabel.textContent = REMATCH_MODE_LABELS[clientState.rematchMode] || REMATCH_MODE_LABELS.all;
  for (const button of refs.rematchModeButtons) {
    const isActive = button.dataset.rematchMode === clientState.rematchMode;
    button.setAttribute("aria-pressed", String(isActive));
    button.disabled = !host;
  }
  if (refs.clearHistoryBtn) {
    const hasHistory = clientState.matchHistory.length > 0;
    refs.clearHistoryBtn.hidden = !host;
    refs.clearHistoryBtn.disabled = !host || !hasHistory;
    refs.clearHistoryBtn.setAttribute("aria-disabled", String(refs.clearHistoryBtn.disabled));
    refs.clearHistoryBtn.textContent = hasHistory ? t("history.clear") : t("history.clearNone");
  }
}

function setBotDifficulty(mode) {
  if (clientState.localMode) {
    setSoloDifficulty(mode);
    return;
  }
  if (!mode || mode === clientState.botDifficulty) {
    return;
  }
  playSound("tap");
  sendSocket({
    type: "set_bot_difficulty",
    difficulty: mode,
  });
}

function setSoloDifficulty(mode) {
  if (!canChangeSoloDifficulty()) return;
  const level = normalizeBotDifficulty(mode);
  safeLocalStorage.set(STORAGE_KEYS.preferredBotDifficulty, level);
  if (refs.homeDifficultySelect) refs.homeDifficultySelect.value = level;
  playSound("tap");
  if (clientState.game?.phase === "finished") {
    // Between games it applies at once: the finished game's replay is already recorded.
    clientState.soloNextDifficulty = null;
    sendSocket({ type: "set_bot_difficulty", difficulty: level });
    return;
  }
  clientState.soloNextDifficulty = level === clientState.botDifficulty ? null : level;
  setFlashMessage(clientState.soloNextDifficulty ? t("solo.difficultyNext", { level: botModeLabel(level) }) : t("solo.difficultySame"));
  render();
}

// A solo game just ended: hand the queued difficulty to the runtime so the rematch uses it.
function applyQueuedSoloDifficulty() {
  const level = clientState.soloNextDifficulty;
  if (!level || !clientState.localMode || !canChangeSoloDifficulty()) return;
  clientState.soloNextDifficulty = null;
  window.setTimeout(() => sendSocket({ type: "set_bot_difficulty", difficulty: level }), 0);
}

// Solo has no room to leave, so on phones (the top bar is hidden while playing) the only way
// back to the home screen was reloading the page, and an installed app had no way at all.
function exitLocalSolo() {
  if (!clientState.localMode) return;
  if (tutorialMachine.active) {
    tutorialMachine.finish("skipped");
  }
  retireLocalSoloRuntime();
  localSoloRuntime = null;
  activeModeContext = null;
  hideHintCallout();
  setGameSheetOpen(false);
  setGamePanelsOpen(false);
  clearBotThinkingTimer();
  stopTargetPulseFrame();
  clientState.localMode = false;
  clientState.roomCode = "";
  clientState.roomPhase = "idle";
  clientState.yourRole = "none";
  clientState.yourSeatIndex = null;
  clientState.seats = [];
  clientState.occupiedSeats = 0;
  clientState.game = null;
  clientState.pendingStep = null;
  clientState.selectedCardId = null;
  clientState.legalTargets = [];
  clientState.keyboardBoardIndex = 0;
  clientState.dailyChallenge = null;
  clientState.botThinkingSeatIndex = null;
  clientState.rematchVoteSeatIndexes = [];
  clientState.rematchRequiredVotes = 0;
  clientState.chatMessages = [];
  clientState.matchHistory = [];
  if (clientState.soloNextDifficulty) {
    clientState.botDifficulty = clientState.soloNextDifficulty;
    clientState.soloNextDifficulty = null;
  }
  updateUrlRoom();
  setFlashMessage(t("solo.exited"));
  playSound("tap");
  render();
  window.scrollTo(0, 0);
  // The focused exit button is gone with the sheet; land keyboard / screen-reader users on the
  // home screen's primary action instead of <body>.
  refs.welcomeCreateBtn?.focus({ preventScroll: true });
}

function setRoomSettings(settings) {
  if (!clientState.roomCode) {
    setFlashMessage(t("host.settings.needRoom"));
    render();
    return;
  }
  playSound("tap");
  sendSocket({
    type: "set_room_settings",
    ...settings,
  });
}

function clearMatchHistory() {
  if (!refs.clearHistoryBtn || refs.clearHistoryBtn.disabled) {
    return;
  }
  if (!isHost() || clientState.localMode) {
    setFlashMessage(t("history.clear.hostOnly"));
    return;
  }
  if (!clientState.matchHistory.length) {
    setFlashMessage(t("history.clear.empty"));
    return;
  }
  const confirmed = window.confirm(t("history.clear.confirm"));
  if (!confirmed) {
    return;
  }
  playSound("tap");
  sendSocket({ type: "clear_match_history" });
}

function hasVotedForRematch() {
  return (
    clientState.yourSeatIndex != null &&
    clientState.rematchVoteSeatIndexes.includes(clientState.yourSeatIndex)
  );
}

function canLeaveRoom() {
  if (!clientState.roomCode || clientState.localMode) {
    return false;
  }
  // During active play, keeping the seat active is safer than forcing a mid-game vacancy.
  // Spectators can leave at any time because they don't block game flow.
  if (clientState.yourRole === "spectator") {
    return true;
  }
  return clientState.roomPhase !== "playing";
}

function ensureAudioContext() {
  if (!mediaFeedbackUnlocked) {
    return null;
  }
  if (clientState.audioMuted) {
    return null;
  }
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) {
    return null;
  }
  if (!audioContext) {
    try {
      audioContext = new AudioContextClass();
    } catch {
      return null;
    }
  }
  if (audioContext.state === "suspended") {
    audioContext.resume().catch(() => {});
  }
  return audioContext;
}

function playSound(name) {
  // Expose for ui-regression before audio-device checks so diagnostics still capture
  // intended sound intent even when audio is effectively muted (volume 0/headless).
  window.__sequenceLastSound = name;
  window.__sequenceSoundHistory = window.__sequenceSoundHistory || [];
  window.__sequenceSoundHistory.push(name);
  if (window.__sequenceSoundHistory.length > 8) window.__sequenceSoundHistory.shift();

  const context = ensureAudioContext();
  if (!context) {
    return;
  }
  const volumeScale = clamp01(clientState.soundVolume / 100, 0);
  if (volumeScale <= 0) {
    return;
  }
  playSoundPattern(context, name, volumeScale);
}



function triggerHaptic(pattern) {
  if (!mediaFeedbackUnlocked) {
    return;
  }
  const normalized = Array.isArray(pattern) ? pattern : [pattern];
  const safePattern = normalized.map((v) => {
    const level = Number(v);
    return Number.isFinite(level) ? Math.max(1, Math.round(level)) : 1;
  });
  // Expose for ui-regression. `last` is overwritten on every call so race-adjacent
  // calls (e.g., jack-action haptic + chip-drop haptic fired ~300ms apart) clobber
  // each other. `history` keeps the last 8 patterns so tests can assert on a
  // *specific* haptic instead of being forced to read between two clobbers.
  window.__sequenceLastHaptic = safePattern;
  window.__sequenceHapticHistory = window.__sequenceHapticHistory || [];
  window.__sequenceHapticHistory.push(safePattern);
  if (window.__sequenceHapticHistory.length > 8) window.__sequenceHapticHistory.shift();
  if (clientState.hapticsMuted) {
    return;
  }
  if (!isVibrationSupported()) {
    return;
  }
  const intensity = clamp01(clientState.hapticsIntensity / 100, 0);
  if (intensity <= 0) {
    return;
  }
  const scaled = safePattern.map((v) => Math.max(1, Math.round(v * intensity)));
  if (!("vibrate" in navigator)) {
    return;
  }
  try {
    navigator.vibrate(scaled);
  } catch {
    // Some browsers expose vibrate but block it; audio/visual feedback still runs.
  }
}

function playJackFeedback(card) {
  if (!card || card.rank !== "J") {
    return false;
  }

  const key = `${card.id || card.label}:${card.action}`;
  const now = Date.now();
  if (lastJackFeedback.key === key && now - lastJackFeedback.at < 1200) {
    return true;
  }
  lastJackFeedback = { key, at: now };

  if (card.action === "remove") {
    playSound("jackCut");
    triggerHaptic([24, 34, 34]);
    return true;
  }

  playSound("jackWild");
  triggerHaptic([18, 28, 18]);
  return true;
}

function getAudioSnapshot() {
  const boardChips = {};
  const board = clientState.game?.board || [];
  for (const cell of board) {
    if (cell.chip) {
      boardChips[cell.id] = cell.chip;
    }
  }
  return {
    roomCode: clientState.roomCode,
    phase: clientState.roomPhase,
    botThinkingSeatIndex: clientState.botThinkingSeatIndex,
    gamePhase: clientState.game?.phase || "",
    winner: clientState.game?.winner || "",
    lastPlacedCellId: clientState.game?.lastPlacedCellId ?? null,
    discardCount: clientState.game?.discardCount ?? 0,
    scores: {
      A: clientState.game?.scores?.A ?? 0,
      B: clientState.game?.scores?.B ?? 0,
    },
    isYourTurn: Boolean(isYourTurn()),
    boardChips,
  };
}

// Describe the most recently appended sequence for `team` so the score-change announcement
// gives SR users a spatial anchor — a sighted player sees the chip animation and a flash
// pulse on the highlighted line, but the canvas is opaque to assistive tech. Returns
// either an empty string (if sequence data is unavailable, e.g., the server snapshot omits
// it for some reason) or a leading-space delimited "라벨1부터 라벨5까지" suffix that slots
// into the existing announcement template without breaking its grammar. Cells are looked up
// by ID into the same board the placement announcement uses, so card labels stay consistent.
function describeNewSequence(team) {
  const sequences = clientState.game?.sequences?.[team];
  if (!Array.isArray(sequences) || sequences.length === 0) {
    return "";
  }
  const sequence = sequences[sequences.length - 1];
  if (!sequence?.cells || sequence.cells.length === 0) {
    return "";
  }
  const board = clientState.game?.board || [];
  const startCell = board[sequence.cells[0]];
  const endCell = board[sequence.cells[sequence.cells.length - 1]];
  if (!startCell || !endCell) {
    return "";
  }
  return t("announce.sequenceRange", { from: startCell.label, to: endCell.label });
}

function resetMobileGameScroll() {
  if (!window.matchMedia?.("(max-width: 680px)").matches) {
    return;
  }
  window.requestAnimationFrame(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "auto" });
  });
}

function playSnapshotSound(previous) {
  if (!previous) {
    return;
  }

  if (!previous.roomCode && clientState.roomCode) {
    playSound("tap");
  }

  // Track game-start in this same cycle so the downstream turn-announcement doesn't
  // overwrite it with rAF (the live region only retains the last text written within a
  // frame). When seat 0 is the active seat at start, both game-start and isYourTurn
  // would fire; combining them here keeps the SR announcement informative without
  // dropping either signal.
  const startedNow = !previous.gamePhase && clientState.game?.phase === "playing";
  if (startedNow) {
    resetMobileGameScroll();
    playSound("sequence");
    const isFirstTurn = isYourTurn();
    // Sound-only feedback skips users who muted audio (we ship muted by default) or run a
    // screen reader. announcePolite here is non-interruptive and lets the SR user know the
    // lobby is now live. We append the turn cue if applicable so the active seat doesn't
    // miss its call to action (the standalone turn announcement is suppressed below for
    // this cycle to avoid the rAF-overwrite race).
    announcePolite(
      isFirstTurn
        ? t("announce.gameStartedYourTurn")
        : t("announce.gameStarted")
    );
  }

  if (previous.botThinkingSeatIndex == null && clientState.botThinkingSeatIndex != null) {
    playSound("thinking");
  }

  if (!previous.winner && clientState.game?.winner) {
    applyQueuedSoloDifficulty();
    const winnerLabel = TEAM_LABELS[clientState.game.winner === "A" ? "A" : "B"];
    // Determine whether THIS client's player belongs to the winning team so we can pick the
    // right side of the audio/haptic story. Spectators get the neutral victory fanfare so
    // they hear *something*; otherwise the match ends in silence on their end.
    const yourPlayer = clientState.game.players?.find((p) => p.seatIndex === clientState.yourSeatIndex);
    const youWon = yourPlayer && yourPlayer.team === clientState.game.winner;
    const youLost = yourPlayer && yourPlayer.team !== clientState.game.winner;
    if (youWon) {
      playSound("victory");
      triggerHaptic(HAPTIC.VICTORY);
      registerVictoryWash(clientState.game.winner);
    } else if (youLost) {
      playSound("defeat");
      triggerHaptic(HAPTIC.MEDIUM);
    } else {
      // Spectator path — winning team's fanfare without the heavy haptic.
      playSound("victory");
    }
    announceAssertive(t("announce.gameOver", { team: winnerLabel }));
    return;
  }

  const rubyScored = Boolean(clientState.game?.scores && clientState.game.scores.A > previous.scores.A);
  const cobaltScored = Boolean(clientState.game?.scores && clientState.game.scores.B > previous.scores.B);
  const scoreChanged = rubyScored || cobaltScored;
  if (rubyScored) {
    triggerScoreFlash("ruby");
    const newSeq = clientState.game?.sequences?.A?.at(-1);
    if (newSeq?.cells) {
      registerSequenceCascade(newSeq.cells, "A");
    }
    announcePolite(
      t("announce.sequence", { team: TEAM_LABELS.A, range: describeNewSequence("A"), score: clientState.game.scores.A })
    );
  }
  if (cobaltScored) {
    triggerScoreFlash("cobalt");
    const newSeq = clientState.game?.sequences?.B?.at(-1);
    if (newSeq?.cells) {
      registerSequenceCascade(newSeq.cells, "B");
    }
    announcePolite(
      t("announce.sequence", { team: TEAM_LABELS.B, range: describeNewSequence("B"), score: clientState.game.scores.B })
    );
  }
  if (!previous.isYourTurn && isYourTurn() && !startedNow) {
    // startedNow already folded the turn cue into the game-start announcement so we'd be
    // overwriting it via rAF if we fired again here for the same cycle.
    announcePolite(t("announce.yourTurn"));
    // Turn-handoff feedback: a rising two-tone chime + medium haptic + a one-shot CSS
    // animation on the turn banner & board panel. Previously the only signal that the
    // player's turn had arrived was a polite SR announcement and a steady-state border
    // color change — easy to miss if the player wasn't looking at the screen.
    playSound("turnStart");
    triggerHaptic(HAPTIC.MEDIUM);
    document.body.dataset.turnJustArrived = "true";
    window.setTimeout(() => {
      if (document.body.dataset.turnJustArrived === "true") {
        delete document.body.dataset.turnJustArrived;
      }
    }, 850);
  }
  const discardAdvanced = clientState.game && clientState.game.discardCount > previous.discardCount;
  const newLastPlacedCellId = clientState.game?.lastPlacedCellId ?? null;
  const lastMoveChanged =
    clientState.game && newLastPlacedCellId != null && newLastPlacedCellId !== previous.lastPlacedCellId;
  const targetCellAfter = lastMoveChanged ? clientState.game.board[newLastPlacedCellId] : null;
  const previousChipAtTargetCell = lastMoveChanged
    ? previous.boardChips?.[newLastPlacedCellId] ?? null
    : null;
  const placedChip = Boolean(lastMoveChanged && targetCellAfter?.chip);
  const removedChip = Boolean(lastMoveChanged && !targetCellAfter?.chip && previousChipAtTargetCell);
  const confirmedCard = clientState.game?.pendingStep?.card || clientState.game?.discardTopCard || null;
  const confirmedJack = discardAdvanced && confirmedCard?.rank === "J";

  if (placedChip) {
    registerChipPlacementAnim(newLastPlacedCellId);
  } else if (removedChip) {
    registerChipRemovalAnim(newLastPlacedCellId, previousChipAtTargetCell);
  }

  // Canvas-rendered moves are opaque to screen readers — they hear the score totals via
  // updateBoardSummary but never the "what just happened" stream that sighted players see
  // through chip animations. Announce each placement/removal with team + cell card label
  // so the SR experience matches what an aggregate updateBoardSummary alone cannot convey.
  // Suppressed when scoreChanged (the score-change announcement covers it more
  // informatively) and when startedNow (the start announcement is already in flight; rAF
  // would otherwise overwrite it). Announcement uses cell.label (e.g., "K♣") rather than
  // row/col because Sequence's board reads by card label in the rules.
  if (lastMoveChanged && !scoreChanged && !startedNow && targetCellAfter) {
    const team = placedChip ? targetCellAfter.chip : previousChipAtTargetCell;
    announcePolite(
      t(placedChip ? "announce.chipPlaced" : "announce.chipRemoved", {
        team: TEAM_LABELS[team === "A" ? "A" : "B"],
        cell: targetCellAfter.label,
      })
    );
  }

  if (confirmedJack) {
    playJackFeedback(confirmedCard);
    // Sequence sound + HAPTIC.SEQUENCE fire from registerSequenceCascade above
    // when scoreChanged. Jack-specific feedback still runs here for the jack
    // gesture itself (cut/wild visual + audio).
  } else if (scoreChanged) {
    // Sound + haptic fire from registerSequenceCascade above so the audio is
    // single-sourced with the visual cascade. No duplicate here.
  } else if (discardAdvanced && placedChip) {
    // chipDrop sound + HAPTIC.HEAVY fire at impact via registerChipPlacementAnim
    // above, synced to the landing frame instead of the network event.
  } else if (discardAdvanced) {
    playSound("select");
  }
}

function maybeSendTurnNotification(previous) {
  if (
    !previous ||
    previous.isYourTurn ||
    !isYourTurn() ||
    !clientState.turnNotificationsEnabled ||
    !notificationsSupported() ||
    window.Notification.permission !== "granted" ||
    !document.hidden
  ) {
    return;
  }

  const player = yourPlayer();
  const title = "Sequence Arena";
  const body = player ? t("notify.turnBody", { name: displayName(player.name) }) : t("notify.turnBodyAnon");
  new window.Notification(title, {
    body,
    icon: "./assets/icon.svg",
    tag: `sequence-turn-${clientState.roomCode}`,
  });
}

function updateUrlRoom() {
  const url = new URL(window.location.href);
  if (clientState.roomCode) {
    url.searchParams.set("room", clientState.roomCode);
  } else {
    url.searchParams.delete("room");
  }
  window.history.replaceState({}, "", url);
}

function buildInviteUrl(roomCode = clientState.roomCode, role = "player") {
  // Start from origin + path so utm_*, source=pwa (manifest start_url), or any other query
  // params the current visitor accumulated do not leak into invite links shared with others.
  // Only the two parameters the recipient actually needs (room, role) are appended.
  const inviteUrl = new URL(`${window.location.origin}${window.location.pathname}`);
  if (roomCode) {
    inviteUrl.searchParams.set("room", roomCode);
  }
  if (role === "spectator") {
    inviteUrl.searchParams.set("role", "spectator");
  }
  return inviteUrl.toString();
}

function getInviteRole() {
  return clientState.yourRole === "spectator" ? "spectator" : "player";
}

function isStaticPagesHost() {
  const runtimeMode =
    document.body?.dataset?.runtimeMode || document.documentElement?.dataset?.runtimeMode || "";
  if (runtimeMode === "github-pages") {
    return true;
  }
  if (window.location.hostname.endsWith(".github.io")) {
    return true;
  }
  if (
    (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1") &&
    window.location.pathname.startsWith("/sequence-arena/")
  ) {
    return true;
  }
  return false;
}

function isOfflineOnlyRuntime() {
  return !window.location.host || window.location.protocol === "file:" || isStaticPagesHost();
}

function isSoloContext() {
  return isOfflineOnlyRuntime() || clientState.localMode;
}

function shouldReconnectSavedRoom() {
  const savedRoomCode = normalizeRoomCode(safeLocalStorage.get(STORAGE_KEYS.room) || "");
  return Boolean(savedRoomCode && savedRoomCode === clientState.roomCode && clientState.sessionId);
}

function currentPlayer() {
  if (!clientState.game) {
    return null;
  }
  return clientState.game.players?.find((player) => player.seatIndex === clientState.game.currentSeatIndex) || null;
}

function yourPlayer() {
  if (!clientState.game || clientState.yourSeatIndex == null) {
    return null;
  }
  return clientState.game.players?.find((player) => player.seatIndex === clientState.yourSeatIndex) || null;
}

function yourHand() {
  return clientState.game?.yourHand || [];
}

function selectedCard() {
  return yourHand().find((card) => card.id === clientState.selectedCardId) || null;
}

function isYourTurn() {
  return (
    clientState.game &&
    clientState.game.phase === "playing" &&
    clientState.game.currentSeatIndex === clientState.yourSeatIndex
  );
}

function isPendingForMe(type = "") {
  return Boolean(
    clientState.pendingStep &&
      clientState.pendingStep.seatIndex === clientState.yourSeatIndex &&
      (!type || clientState.pendingStep.type === type)
  );
}

function hasActionTransport() {
  return clientState.localMode || clientState.socketReady;
}

function canChooseCard() {
  return Boolean(hasActionTransport() && isYourTurn() && !clientState.pendingStep);
}

function canUseDiscardPile() {
  return hasActionTransport() && isPendingForMe("discard");
}

function canUseDeckPile() {
  return hasActionTransport() && isPendingForMe("draw");
}

function computeSelectionState() {
  const card = selectedCard();
  const player = yourPlayer();
  if (!card || !player || !canChooseCard()) {
    clientState.legalTargets = [];
    clientState.keyboardBoardIndex = 0;
    stopTargetPulseFrame();
    return;
  }
  const targets = getLegalTargets(clientState.game, card, player.team);
  clientState.legalTargets = targets;
  if (clientState.keyboardBoardIndex >= targets.length) {
    clientState.keyboardBoardIndex = 0;
  }
  if (targets.length > 0) {
    scheduleTargetPulseFrame();
  } else {
    stopTargetPulseFrame();
  }
}

function clearSelection() {
  clientState.selectedCardId = null;
  clientState.legalTargets = [];
  clientState.keyboardBoardIndex = 0;
  stopTargetPulseFrame();
}

function applyRoomSnapshot(payload) {
  spectatorClosedRecoveryAttempted = false;
  const previousAudioSnapshot = getAudioSnapshot();
  const source = asObject(payload);
  if (!source) {
    return;
  }
  const previousBotThinkingSeatIndex = clientState.botThinkingSeatIndex;
  clientState.localMode = Boolean(source.localMode);
  clientState.roomCode = sanitizeRoomCodeCandidate(source.roomCode || "");
  clientState.roomPhase = source.phase || "lobby";
  const seats = normalizeSeats(source.seats);
  clientState.seats = seats;
  const requestedTeamSize = normalizeTeamSize(source.teamSize || 3);
  const requiredPlayers = Number.isFinite(Number(source.requiredPlayers))
    ? Math.max(requestedTeamSize * 2, Math.trunc(Number(source.requiredPlayers)))
    : requestedTeamSize * 2;
  const snapshotYourRole = source.yourRole === "spectator" ? "spectator" : source.yourRole === "player" ? "player" : source.yourSeatIndex == null ? "none" : "player";
  clientState.yourRole = snapshotYourRole;
  clientState.yourSeatIndex =
    // `== null` first: Number(null) is 0, so a detached snapshot (yourSeatIndex: null) read as seat 0.
    snapshotYourRole === "spectator" || source.yourSeatIndex == null
      ? null
      : clampInt(source.yourSeatIndex, null, 0, Math.max(0, seats.length - 1));
  clientState.teamSize = requestedTeamSize;
  clientState.requiredPlayers = Math.max(requestedTeamSize * 2, Math.max(requiredPlayers, seats.length || requestedTeamSize * 2));
  clientState.occupiedSeats =
    Number.isFinite(Number(source.occupiedSeats)) && source.occupiedSeats >= 0
      ? Math.trunc(Number(source.occupiedSeats))
      : seats.filter((seat) => seat.occupied).length;
  clientState.preferredTeamSize = clientState.teamSize;
  clientState.spectatorCount = Math.max(0, Math.trunc(Number(source.spectatorCount) || 0));
  clientState.spectators = normalizeSpectators(source.spectators);
  clientState.allowSpectators = source.allowSpectators !== false;
  let normalizedBotThinkingSeatIndex = null;
  if (source.botThinkingSeatIndex !== null && source.botThinkingSeatIndex !== undefined && source.botThinkingSeatIndex !== "") {
    const parsedBotThinkingSeatIndex = Number(source.botThinkingSeatIndex);
    if (Number.isFinite(parsedBotThinkingSeatIndex) && Number.isInteger(parsedBotThinkingSeatIndex) && parsedBotThinkingSeatIndex >= 0) {
      normalizedBotThinkingSeatIndex = parsedBotThinkingSeatIndex;
    }
  }
  clientState.botDifficulty = normalizeBotDifficulty(source.botDifficulty);
  clientState.rematchMode = normalizeRematchMode(source.rematchMode);
  clientState.rematchVoteSeatIndexes = normalizeRematchVoteSeatIndexes(source.rematchVoteSeatIndexes);
  clientState.rematchRequiredVotes = Math.max(0, Math.trunc(Number(source.rematchRequiredVotes) || 0));
  clientState.maxMatchHistory = normalizeMaxMatchHistory(source.maxMatchHistory);
  clientState.matchHistory = normalizeMatchHistory(source.matchHistory);
  clientState.dailyChallenge = clientState.localMode ? normalizeDailyChallengeMeta(source.dailyChallenge) : null;
  maybeRecordLocalSoloResult();
  clientState.chatMessages = normalizeChatMessages(source.chatMessages);
  clientState.isHost = source.isHost === true;
  clientState.game = normalizeGameSnapshot(source.game);
  clientState.pendingStep = clientState.game?.pendingStep || null;

  clientState.botThinkingSeatIndex = normalizedBotThinkingSeatIndex;
  if (previousBotThinkingSeatIndex !== clientState.botThinkingSeatIndex) {
    syncBotThinkingTimer(clientState.botThinkingSeatIndex);
  }

  clientState.sessionId = source.yourSessionId || clientState.sessionId;
  if (source.systemMessage) {
    setFlashMessage(engineText(source.systemMessage));
  }

  saveSessionMeta();
  if (!clientState.localMode) {
    updateUrlRoom();
  }

  const activeHand = yourHand();
  if (!activeHand.some((card) => card.id === clientState.selectedCardId) || !isYourTurn()) {
    clearSelection();
  } else {
    computeSelectionState();
  }
  playSnapshotSound(previousAudioSnapshot);
  render();
  maybeSendTurnNotification(previousAudioSnapshot);
}

function reconnectToSavedRoom() {
  if (!clientState.roomCode || !clientState.sessionId || clientState.reconnectAttempted) {
    return;
  }
  clientState.reconnectAttempted = true;
  sendSocket({
    type: "reconnect_room",
    roomCode: clientState.roomCode,
    sessionId: clientState.sessionId,
  });
}

function maybeAutoJoinSharedRoom() {
  const sharedRoomCode = sanitizeRoomCodeCandidate(urlRoomCode || "");
  const isSpectatorRole = resolveJoinRole() === "spectator";
  // Both name fields start out holding the default "플레이어" / "Player". That is not a name the
  // visitor chose, so a first visit from an invite asks for one instead of joining under it.
  const chosenName = (input) => {
    const value = String(input?.value || "").trim();
    return value && !DEFAULT_PLAYER_NAMES.has(value) ? value : "";
  };
  const enteredJoinName = chosenName(refs.joinName);
  const enteredCreateName = chosenName(refs.createName);
  const storedName = safeLocalStorage.get(STORAGE_KEYS.name) || "";
  const hasStoredName = typeof storedName === "string" && storedName.trim().length > 0;
  const rawJoinName = enteredJoinName || enteredCreateName || (hasStoredName ? storedName : "");
  const joinName = rawJoinName ? normalizePlayerName(rawJoinName) : "";
  if (
    !sharedRoomCode ||
    clientState.autoJoinAttempted ||
    !clientState.socketReady ||
    clientState.game ||
    clientState.yourSeatIndex != null
  ) {
    return;
  }

  if (!rawJoinName) {
    clientState.autoJoinAttempted = true;
    // The visitor is not in the room yet. Keep the code in the join form only: left in the room
    // state, it switches the screen to an empty lobby for that room and hides the join form.
    clientState.roomCode = "";
    if (refs.joinName) {
      refs.joinName.value = "";
    }
    if (refs.joinCode) {
      refs.joinCode.value = sharedRoomCode;
    }
    setFlashMessage(
      isSpectatorRole
        ? t("join.auto.needNameSpectator", { code: sharedRoomCode })
        : t("join.auto.needName", { code: sharedRoomCode })
    );
    // Render first: the join form only becomes visible once the room state is cleared, and
    // focusing it while hidden neither focuses nor scrolls it into view on a phone.
    render();
    focusInviteJoinForm();
    return;
  }

  clientState.autoJoinAttempted = true;
  clientState.lastName = joinName;
  if (refs.createName) {
    refs.createName.value = joinName;
  }
  if (refs.joinName) {
    refs.joinName.value = joinName;
  }
  safeLocalStorage.set(STORAGE_KEYS.name, joinName);
  sendSocket({
    type: "join_room",
    name: joinName,
    roomCode: sharedRoomCode,
    sessionId: clientState.sessionId,
    role: resolveJoinRole(),
  });
  setFlashMessage(
    isSpectatorRole
      ? t("join.auto.joiningSpectator", { code: sharedRoomCode })
      : t("join.auto.joining", { code: sharedRoomCode })
  );
  render();
}

// A new local game replaces the runtime. The old one's pending bot move (a timer, or a
// worker answer) must not land in the new game, and the per-game bookkeeping starts over:
// every runtime numbers its matches from 1, so a stale counter skipped the new game's first
// result (a daily played after the tutorial was never recorded) and offered the previous
// game's replay on the new result screen.
function retireLocalSoloRuntime() {
  if (localSoloRuntime) {
    localSoloRuntime.clearBotTimer();
    localSoloRuntime.onSnapshot = null;
  }
  lastRecordedLocalMatchNumber = 0;
  pendingReplayToSave = null;
  pendingReplaySaved = false;
  pendingModeShare = null;
}

function startOfflineSolo(options = {}) {
  const daily = options.daily === true;
  const tutorial = options.tutorial === true;
  // Starting any non-tutorial game while the coach is up ends the lesson — otherwise the
  // step machine would keep narrating a game it no longer describes.
  if (tutorialMachine.active && !tutorial) {
    tutorialMachine.finish("skipped");
  }
  const name = normalizePlayerName(refs.createName?.value || clientState.lastName || "");
  if (typeof dismissWelcome === "function") {
    dismissWelcome();
  }
  clientState.lastName = name;
  if (refs.createName) {
    refs.createName.value = name;
  }
  safeLocalStorage.set(STORAGE_KEYS.name, name);
  clientState.localMode = true;
  clientState.socketReady = false;
  clientState.reconnectAttempted = false;
  clientState.reconnectAttempts = 0;
  clearBotThinkingTimer();
  if (clientState.reconnectTimer) {
    window.clearTimeout(clientState.reconnectTimer);
    clientState.reconnectTimer = null;
  }
  if (clientState.socket && clientState.socket.readyState !== WebSocket.CLOSED) {
    try {
      clientState.socket.close();
    } catch {
      // ignore
    }
  }
  clientState.roomCode = "";
  updateUrlRoom();
  retireLocalSoloRuntime();
  localSoloRuntime = new LocalSoloRuntime({
    onSnapshot: applyRoomSnapshot,
    chooseAction: chooseSoloBotAction,
  });
  const dateKey = dailyDateKey();
  if (clientState.soloNextDifficulty && !daily && !tutorial) {
    clientState.botDifficulty = clientState.soloNextDifficulty;
  }
  clientState.soloNextDifficulty = null;
  localSoloRuntime.start({
    name,
    sessionId: clientState.sessionId,
    difficulty: clientState.botDifficulty,
    seed: daily ? dailySeed(dateKey) : tutorial ? TUTORIAL_SEED : "",
    daily: daily ? { dateKey, number: dailyChallengeNumber(dateKey) } : null,
    tutorial,
  });
  if (!daily && !tutorial) {
    // The daily start keeps the runtime's own system message ("같은 보드와 손패…") so the
    // mode explanation is not immediately overwritten by a generic flash.
    setFlashMessage(t("solo.started"));
  }
  playSound("tap");
}

// Start a solo-content game (puzzle / gauntlet / survival / time-attack): a seeded local match
// that may begin from a curated setup prefix and carries mode metadata into finish. Reuses the
// same teardown as startOfflineSolo, then starts the runtime with the mode context. Plain solo /
// daily / tutorial keep their own dedicated entry points untouched.
function startSoloContent({ difficulty = clientState.botDifficulty, seed = "", setupMoves = null, mode = null, flash = "" } = {}) {
  if (tutorialMachine.active) {
    tutorialMachine.finish("skipped");
  }
  const name = normalizePlayerName(refs.createName?.value || clientState.lastName || "");
  if (typeof dismissWelcome === "function") {
    dismissWelcome();
  }
  clientState.lastName = name;
  if (refs.createName) {
    refs.createName.value = name;
  }
  safeLocalStorage.set(STORAGE_KEYS.name, name);
  clientState.localMode = true;
  clientState.socketReady = false;
  clientState.reconnectAttempted = false;
  clientState.reconnectAttempts = 0;
  clearBotThinkingTimer();
  if (clientState.reconnectTimer) {
    window.clearTimeout(clientState.reconnectTimer);
    clientState.reconnectTimer = null;
  }
  if (clientState.socket && clientState.socket.readyState !== WebSocket.CLOSED) {
    try {
      clientState.socket.close();
    } catch {
      // ignore
    }
  }
  clientState.roomCode = "";
  updateUrlRoom();
  pendingModeShare = null;
  retireLocalSoloRuntime();
  localSoloRuntime = new LocalSoloRuntime({
    onSnapshot: applyRoomSnapshot,
    chooseAction: chooseSoloBotAction,
  });
  localSoloRuntime.start({
    name,
    sessionId: clientState.sessionId,
    difficulty,
    seed,
    setupMoves,
    mode,
  });
  if (flash) {
    setFlashMessage(flash);
  }
  playSound("tap");
}

function handleCreateRoom(event) {
  event.preventDefault();
  if (refs.createRoomBtn?.disabled) return;
  if (typeof dismissWelcome === "function") {
    dismissWelcome();
  }
  if (isOfflineOnlyRuntime()) {
    setFlashMessage(t("gateway.createRoom.staticFlash"));
    render();
    return;
  }
  // Refuse the click outright when the WS is not ready, so the user gets a clear hint
  // instead of clicking an apparently-active button that produces no result.
  if (!clientState.socketReady) {
    setFlashMessage(t("conn.lostReconnecting"));
    render();
    return;
  }
  const name = sanitizePlayerName(refs.createName?.value || "");
  if (!name) {
    if (refs.createNameHint) {
      refs.createNameHint.textContent = t("gateway.nameHint.error");
    }
    refs.createName?.setAttribute("aria-invalid", "true");
    if (refs.createName && typeof refs.createName.focus === "function") {
      refs.createName.focus();
      if (typeof refs.createName.setSelectionRange === "function") {
        refs.createName.setSelectionRange(0, refs.createName.value.length);
      }
    }
    setFlashMessage(t("gateway.createRoom.needNameFlash"));
    render();
    return;
  }
  if (refs.createName) {
    refs.createName.removeAttribute("aria-invalid");
  }
  if (refs.createNameHint) {
    refs.createNameHint.textContent = t("gateway.nameHint.length");
  }
  if (refs.createRoomBtn) {
    refs.createRoomBtn.disabled = true;
    window.setTimeout(() => {
      if (!clientState.roomCode) {
        refs.createRoomBtn.disabled = false;
      }
    }, 1500);
  }

  clientState.lastName = name;
  safeLocalStorage.set(STORAGE_KEYS.name, name);
  clientState.roomCode = "";
  clientState.roomPhase = "idle";
  clientState.yourRole = "none";
  clientState.yourSeatIndex = null;
  clientState.teamSize = normalizeTeamSize(clientState.preferredTeamSize);
  clientState.requiredPlayers = clientState.teamSize * 2;
  clientState.occupiedSeats = 0;
  clientState.spectatorCount = 0;
  clientState.spectators = [];
  clientState.allowSpectators = true;
  clearBotThinkingTimer();
  clientState.rematchMode = "all";
  clientState.matchHistory = [];
  clientState.maxMatchHistory = DEFAULT_MAX_MATCH_HISTORY;
  clientState.game = null;
  clientState.pendingStep = null;
  clientState.reconnectAttempted = false;
  saveSessionMeta();
  sendSocket({
    type: "create_room",
    name,
    sessionId: clientState.sessionId,
    teamSize: clientState.preferredTeamSize,
  });
}

// --- Quick-match queue + client-side offline ranked standing (FEAT-004, Axis C) ------
// The client-side offline "ranked profile" degrades the ranked experience for the Pages
// static host (and any server-less runtime): it simply mirrors the personal, offline Elo
// rating computed by shared/progression.js against the bot-tier anchors. This is NOT a
// networked global ladder — the free-tier tradeoff surfaced in the UI copy.
function loadRankedProfile() {
  try {
    const raw = JSON.parse(safeLocalStorage.get(STORAGE_KEYS.rankedProfile) || "null");
    if (raw && typeof raw === "object" && Number.isFinite(Number(raw.rating))) {
      return { rating: Math.round(Number(raw.rating)) };
    }
  } catch {
    // fall through to derive from progression
  }
  return { rating: Math.round(Number(progressionCache?.rating) || 1200) };
}

function saveRankedProfile() {
  const rating = Math.round(Number(progressionCache?.rating) || 1200);
  safeLocalStorage.set(STORAGE_KEYS.rankedProfile, JSON.stringify({ rating }));
  return { rating };
}

function offlineRankedLabel() {
  const profile = loadRankedProfile();
  const title = rankTitleForRating(profile.rating);
  const titleText = activeLocale() === "en" ? title.en : title.ko;
  return t("quickMatch.offlineStanding", { rating: String(profile.rating), title: titleText });
}

function handleQuickMatchClick() {
  if (typeof dismissWelcome === "function") {
    dismissWelcome();
  }
  // Static/offline host: the button is disabled, but guard the handler too so a stray
  // keyboard activation still explains the degradation and points to offline solo.
  if (isOfflineOnlyRuntime()) {
    saveRankedProfile();
    setFlashMessage(t("quickMatch.staticHint"));
    render();
    return;
  }
  if (clientState.quickMatchQueued) {
    sendSocket({ type: "queue_leave" });
    clientState.quickMatchQueued = false;
    clientState.quickMatchStatus = null;
    setFlashMessage(t("quickMatch.left"));
    render();
    return;
  }
  if (!clientState.socketReady) {
    setFlashMessage(t("conn.lostReconnecting"));
    render();
    return;
  }
  const name = sanitizePlayerName(refs.createName?.value || clientState.lastName || "");
  if (!name) {
    setFlashMessage(t("quickMatch.needName"));
    render();
    return;
  }
  clientState.lastName = name;
  safeLocalStorage.set(STORAGE_KEYS.name, name);
  clientState.quickMatchQueued = true;
  clientState.quickMatchStatus = null;
  sendSocket({
    type: "queue_join",
    name,
    sessionId: clientState.sessionId,
    teamSize: normalizeTeamSize(clientState.preferredTeamSize),
    ranked: true,
  });
  setFlashMessage(t("quickMatch.joined"));
  render();
}

// Called by the net-client message handler on a server-emitted queue_status.
function applyQueueStatus(payload) {
  if (payload.timedOut || payload.position === 0) {
    clientState.quickMatchQueued = false;
    clientState.quickMatchStatus = null;
    if (payload.timedOut) {
      setFlashMessage(t("quickMatch.timedOut"));
    }
  } else {
    clientState.quickMatchQueued = true;
    clientState.quickMatchStatus = {
      position: payload.position,
      waiting: payload.waiting,
      needed: payload.needed,
    };
  }
  render();
}

// Called by the net-client message handler on a server-emitted match_found. The socket is
// already attached server-side; joining by room code binds the client to the started room.
function applyMatchFound(payload) {
  clientState.quickMatchQueued = false;
  clientState.quickMatchStatus = null;
  setFlashMessage(t("quickMatch.matchFound"));
  const name = clientState.lastName || sanitizePlayerName(refs.createName?.value || "");
  clientState.roomCode = normalizeRoomCode(payload.roomCode || "");
  saveSessionMeta();
  updateUrlRoom();
  sendSocket({
    type: "join_room",
    name,
    roomCode: clientState.roomCode,
    sessionId: clientState.sessionId,
    role: "player",
  });
  render();
}

function renderQuickMatch() {
  const offlineOnlyRuntime = isOfflineOnlyRuntime();
  if (refs.quickMatchNote) {
    refs.quickMatchNote.textContent = offlineOnlyRuntime
      ? `${t("quickMatch.tradeoff")} · ${offlineRankedLabel()}`
      : t("quickMatch.tradeoff");
  }
  if (refs.quickMatchBtn) {
    if (offlineOnlyRuntime) {
      refs.quickMatchBtn.disabled = true;
      refs.quickMatchBtn.dataset.staticDisabled = "true";
      refs.quickMatchBtn.textContent = t("quickMatch.serverNeeded");
      refs.quickMatchBtn.title = t("quickMatch.staticHint");
    } else {
      if (refs.quickMatchBtn.dataset.staticDisabled === "true") {
        refs.quickMatchBtn.disabled = false;
        delete refs.quickMatchBtn.dataset.staticDisabled;
      }
      refs.quickMatchBtn.disabled = false;
      refs.quickMatchBtn.textContent = clientState.quickMatchQueued
        ? t("quickMatch.cancel")
        : t("quickMatch.button");
      refs.quickMatchBtn.title = t("quickMatch.buttonTitle");
    }
  }
  if (refs.quickMatchStatus) {
    if (!offlineOnlyRuntime && clientState.quickMatchQueued && clientState.quickMatchStatus) {
      refs.quickMatchStatus.hidden = false;
      refs.quickMatchStatus.textContent = t("quickMatch.status", {
        position: String(clientState.quickMatchStatus.position),
        waiting: String(clientState.quickMatchStatus.waiting),
        needed: String(clientState.quickMatchStatus.needed),
      });
    } else if (!offlineOnlyRuntime && clientState.quickMatchQueued) {
      refs.quickMatchStatus.hidden = false;
      refs.quickMatchStatus.textContent = t("quickMatch.searching");
    } else {
      refs.quickMatchStatus.hidden = true;
      refs.quickMatchStatus.textContent = "";
    }
  }
}

function handleJoinRoom(event) {
  event.preventDefault();
  if (refs.joinRoomBtn?.disabled) return;
  if (typeof dismissWelcome === "function") {
    dismissWelcome();
  }
  if (isOfflineOnlyRuntime()) {
    setFlashMessage(t("gateway.joinRoom.staticFlash"));
    render();
    return;
  }
  if (!clientState.socketReady) {
    setFlashMessage(t("conn.lostReconnecting"));
    render();
    return;
  }
  const name = sanitizePlayerName(refs.joinName.value);
  const roomCode = normalizeRoomCode(refs.joinCode.value);
  clearJoinServerErrorHint();
  clearBotThinkingTimer();

  const isNameValid = hasValidJoinName();
  const isCodeValid = hasValidJoinCode();

  if (!isNameValid || !isCodeValid) {
    if (!name && refs.joinName) {
      refs.joinName.setAttribute("aria-invalid", "true");
      if (refs.joinNameHint) {
        refs.joinNameHint.textContent = t("gateway.nameHint.error");
      }
      refs.joinName.focus();
      if (typeof refs.joinName.setSelectionRange === "function") {
        refs.joinName.setSelectionRange(0, refs.joinName.value.length);
      }
    } else if (!roomCode && refs.joinCode) {
      refs.joinCode.setAttribute("aria-invalid", "true");
      if (refs.joinCodeHint) {
        refs.joinCodeHint.textContent = t("join.codeHintError");
      }
      refs.joinCode.focus();
      if (typeof refs.joinCode.setSelectionRange === "function") {
        refs.joinCode.setSelectionRange(0, refs.joinCode.value.length);
      }
    }
    setFlashMessage(t("gateway.joinRoom.needBoth"));
    render();
    return;
  }
  // The input has pattern="[A-Za-z0-9]{4,6}" but our preventDefault() bypasses native form
  // validation, so a short code like "AB" survives normalizeRoomCode (which only caps max
  // length). Catch it here so the user gets immediate feedback matching the hint text
  // instead of a server round-trip + a generic "방 코드 형식이 올바르지 않습니다." error.
  if (roomCode.length < 4) {
    if (refs.joinCode) {
      refs.joinCode.focus();
      if (typeof refs.joinCode.setSelectionRange === "function") {
        refs.joinCode.setSelectionRange(0, refs.joinCode.value.length);
      }
    }
    setFlashMessage(t("join.codeHintError"));
    render();
    return;
  }
  if (refs.joinName) {
    refs.joinName.removeAttribute("aria-invalid");
  }
  if (refs.joinNameHint) {
    refs.joinNameHint.textContent = t("gateway.nameHint");
  }

  if (refs.joinRoomBtn) {
    refs.joinRoomBtn.disabled = true;
    window.setTimeout(() => {
      if (clientState.yourRole === "none") {
        refs.joinRoomBtn.disabled = false;
      }
    }, 1500);
  }

  clientState.lastName = name;
  clientState.roomCode = roomCode;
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
  clientState.matchHistory = [];
  clientState.maxMatchHistory = DEFAULT_MAX_MATCH_HISTORY;
  clientState.game = null;
  clientState.pendingStep = null;
  clientState.reconnectAttempted = false;
  saveSessionMeta();
  sendSocket({
    type: "join_room",
    name,
    roomCode,
    sessionId: clientState.sessionId,
    role: resolveJoinRole(),
  });
}

function leaveCurrentRoom() {
  if (clientState.localMode) {
    exitLocalSolo();
    return;
  }
  if (!canLeaveRoom()) {
    setFlashMessage(
      clientState.roomPhase === "playing"
        ? t("share.leave.playingFlash")
        : t("share.leave.noRoomFlash")
    );
    return;
  }
  if (!clientState.roomCode) {
    return;
  }
  const confirmed = window.confirm(t("share.leave.confirm"));
  if (!confirmed) {
    return;
  }
  if (refs.leaveRoomBtn) {
    refs.leaveRoomBtn.disabled = true;
  }
  sendSocket({ type: "leave_room" });
  setFlashMessage(t("share.leave.pending"));
  playSound("tap");
  window.setTimeout(() => {
    if (!clientState.roomCode) {
      return;
    }
    if (refs.leaveRoomBtn) {
      refs.leaveRoomBtn.disabled = !canLeaveRoom();
    }
    if (!canLeaveRoom() && !clientState.game) {
      render();
    }
  }, 1200);
}

function flashCopiedButton(button) {
  if (!button || prefersReducedMotion()) return;
  button.classList.remove("copy-flash");
  button.getBoundingClientRect();
  button.classList.add("copy-flash");
  // Cancel any earlier teardown timer so a rapid second click does not get its flash cut
  // short when an older 1200ms timer fires partway through the new visual.
  if (button.dataset.copyFlashTimer) {
    window.clearTimeout(Number(button.dataset.copyFlashTimer));
  }
  const timerId = window.setTimeout(() => {
    button.classList.remove("copy-flash");
    delete button.dataset.copyFlashTimer;
  }, 1200);
  button.dataset.copyFlashTimer = String(timerId);
}

async function writeToClipboard(text) {
  // Prefer the modern async Clipboard API when available and the page runs on a secure context.
  // The Promise can reject if the browser denies permission (focus lost, in-app webview that
  // blocks clipboard, user cancelled the prompt) — without try/catch the rejection bubbles out
  // of the click handler and the user sees neither success nor a polite fallback.
  if (window.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Drop through to the execCommand fallback below; many in-app browsers throw here.
    }
  }
  // Fallback: use a hidden textarea + document.execCommand("copy"). Works on http://127.0.0.1 dev
  // and on older Safari / in-app browsers where Clipboard API is blocked.
  let scratch = null;
  try {
    scratch = document.createElement("textarea");
    scratch.value = text;
    scratch.setAttribute("readonly", "");
    scratch.style.position = "absolute";
    scratch.style.left = "-9999px";
    scratch.style.opacity = "0";
    document.body.appendChild(scratch);
    scratch.select();
    const ok = document.execCommand?.("copy");
    return Boolean(ok);
  } catch {
    return false;
  } finally {
    if (scratch) {
      try {
        document.body.removeChild(scratch);
      } catch {
        // ignore
      }
    }
  }
}

async function copyRoomLink(role = getInviteRole()) {
  if (!clientState.roomCode) {
    setFlashMessage(t("share.noCodeYet"));
    render();
    return;
  }

  const isSpectatorInvite = role === "spectator";
  const ok = await writeToClipboard(buildInviteUrl(clientState.roomCode, role));
  if (ok) {
    setFlashMessage(
      isSpectatorInvite
        ? t("share.spectatorLinkCopied", { code: clientState.roomCode })
        : t("share.inviteLinkCopied", { code: clientState.roomCode })
    );
    flashCopiedButton(refs.copyRoomBtn);
    flashCopiedButton(refs.roomLinkPreview);
    flashCopiedButton(refs.shareRoomBtn);
    playSound("tap");
  } else {
    setFlashMessage(t("share.inviteLinkUnsupported", { code: clientState.roomCode }));
  }
  render();
}

async function copySpectatorLink() {
  if (!clientState.roomCode) {
    setFlashMessage(t("share.noSpectatorLinkYet"));
    render();
    return;
  }

  const ok = await writeToClipboard(buildInviteUrl(clientState.roomCode, "spectator"));
  if (ok) {
    setFlashMessage(t("share.spectatorLinkCopied", { code: clientState.roomCode }));
    flashCopiedButton(refs.copySpectatorLinkBtn);
    playSound("tap");
  } else {
    setFlashMessage(t("share.spectatorLinkUnsupported", { code: clientState.roomCode }));
  }
  render();
}

async function copyRoomCode(button = null) {
  if (!clientState.roomCode) {
    setFlashMessage(t("share.noCodeYet"));
    render();
    return;
  }

  const ok = await writeToClipboard(clientState.roomCode);
  if (ok) {
    setFlashMessage(t("share.codeCopied", { code: clientState.roomCode }));
    flashCopiedButton(button || refs.copyCodeBtn);
    playSound("tap");
  } else {
    setFlashMessage(t("share.codeUnsupported", { code: clientState.roomCode }));
  }
  render();
}

async function shareRoom() {
  if (!clientState.roomCode) {
    setFlashMessage(t("share.noRoomYet"));
    render();
    return;
  }

  const sharePayload = {
    title: t("share.invite.title"),
    text: t("share.invite.text", { code: clientState.roomCode }),
    url: buildInviteUrl(undefined, getInviteRole()),
  };

  if (navigator.share) {
    try {
      await navigator.share(sharePayload);
      setFlashMessage(t("share.sheetOpened", { code: clientState.roomCode }));
      flashCopiedButton(refs.shareRoomBtn);
      playSound("tap");
      render();
      return;
    } catch (error) {
      // AbortError = the user dismissed the sheet on purpose; treat as success and skip
      // the clipboard fallback so we do not surprise them with a paste-buffer change.
      if (error && (error.name === "AbortError" || /cancel/i.test(error.message || ""))) {
        return;
      }
      // Anything else (NotAllowedError on permission-blocked share, in-app webview that
      // throws on share, transient platform glitch) — fall through to the clipboard path so
      // the user still gets the invite text instead of a silent failure.
    }
  }

  await copyRoomLink();
}

function toggleSound() {
  clientState.audioMuted = !clientState.audioMuted;
  safeLocalStorage.set(STORAGE_KEYS.soundMuted, String(clientState.audioMuted));
  if (!clientState.audioMuted && clientState.soundVolume === 0) {
    setSoundVolume(70);
    return;
  }
  updateSoundButton();
  updateFeedbackControls();
  if (!clientState.audioMuted) {
    playSound("tap");
  }
}

function setSoundVolume(percent) {
  const next = clamp01(Number(percent) / 100, clientState.soundVolume / 100);
  if (next === (clientState.soundVolume / 100)) {
    return;
  }
  clientState.soundVolume = Math.round(next * 100);
  safeLocalStorage.set(STORAGE_KEYS.soundVolume, String(clientState.soundVolume));
  if (clientState.soundVolume === 0 && !clientState.audioMuted) {
    clientState.audioMuted = true;
    safeLocalStorage.set(STORAGE_KEYS.soundMuted, "true");
    announcePolite(t("settings.announce.soundOff"));
  } else if (clientState.soundVolume > 0 && clientState.audioMuted) {
    clientState.audioMuted = false;
    safeLocalStorage.set(STORAGE_KEYS.soundMuted, "false");
    announcePolite(t("settings.announce.soundOn"));
  }
  updateSoundButton();
  updateFeedbackControls();
}

function toggleHaptics() {
  if (!isVibrationSupported()) {
    setFlashMessage(t("settings.hapticsUnsupportedFlash"));
    updateHapticsButton();
    return;
  }
  clientState.hapticsMuted = !clientState.hapticsMuted;
  safeLocalStorage.set(STORAGE_KEYS.hapticsMuted, String(clientState.hapticsMuted));
  if (!clientState.hapticsMuted && clientState.hapticsIntensity === 0) {
    setHapticsIntensity(70);
    return;
  }
  updateHapticsButton();
  updateFeedbackControls();
  if (!clientState.hapticsMuted) {
    triggerHaptic([18]);
  }
  announcePolite(clientState.hapticsMuted ? t("settings.announce.hapticsOff") : t("settings.announce.hapticsOn"));
}

function updateHapticsButton() {
  if (!refs.hapticsToggleBtn) return;
  const supported = isVibrationSupported();
  const muted = clientState.hapticsMuted || !supported;
  setToggleIcon(refs.hapticsToggleBtn, muted ? "vibrateOff" : "vibrate");
  refs.hapticsToggleBtn.disabled = !supported;
  refs.hapticsToggleBtn.setAttribute("aria-disabled", String(!supported));
  refs.hapticsToggleBtn.setAttribute("aria-pressed", String(!muted));
  refs.hapticsToggleBtn.setAttribute("aria-label", supported ? t("settings.haptics") : t("settings.hapticsUnsupported"));
  refs.hapticsToggleBtn.title = supported ? t("settings.haptics") : t("settings.hapticsUnsupportedShort");
}

function setHapticsIntensity(percent) {
  const next = clamp01(Number(percent) / 100, clientState.hapticsIntensity / 100);
  if (next === clientState.hapticsIntensity / 100) {
    return;
  }
  clientState.hapticsIntensity = Math.round(next * 100);
  safeLocalStorage.set(STORAGE_KEYS.hapticsIntensity, String(clientState.hapticsIntensity));
  if (clientState.hapticsIntensity === 0 && !clientState.hapticsMuted) {
    clientState.hapticsMuted = true;
    safeLocalStorage.set(STORAGE_KEYS.hapticsMuted, "true");
    announcePolite(t("settings.announce.hapticsOff"));
  } else if (clientState.hapticsIntensity > 0 && clientState.hapticsMuted) {
    clientState.hapticsMuted = false;
    safeLocalStorage.set(STORAGE_KEYS.hapticsMuted, "false");
    announcePolite(t("settings.announce.hapticsOn"));
  }
  updateHapticsButton();
  updateFeedbackControls();
}

function setSelectedCard(cardId) {
  if (!canChooseCard()) {
    return;
  }
  clientState.selectedCardId = clientState.selectedCardId === cardId ? null : cardId;
  playSound(clientState.selectedCardId ? "select" : "tap");
  triggerHaptic(clientState.selectedCardId ? [8] : [5]);
  const index = yourHand().findIndex((card) => card.id === cardId);
  if (index >= 0) {
    clientState.keyboardHandIndex = index;
  }
  computeSelectionState();
  render();
}

// Strategic hint: ask the local runtime's SMART bot for the recommended move and surface it
// by selecting the card and pointing the board cursor at the suggested cell — a learning aid
// that reuses the proven evaluator. Local-mode only (solo / daily / tutorial), where the
// client holds the full game state the bot needs.
function canShowHint() {
  return Boolean(
    clientState.localMode &&
      localSoloRuntime &&
      clientState.roomPhase === "playing" &&
      isYourTurn() &&
      !clientState.pendingStep
  );
}

function showHint() {
  if (!canShowHint()) {
    return;
  }
  const explained = localSoloRuntime.suggestMoveExplained();
  const suggestion = explained ? explained.suggestion : null;
  if (!suggestion) {
    setFlashMessage(t("hint.none"));
    render();
    return;
  }
  clientState.selectedCardId = suggestion.cardId;
  computeSelectionState();
  const card = yourHand().find((entry) => entry.id === suggestion.cardId);
  const cardLabel = card ? card.label : t("hint.fallbackCard");
  // The explanation is an i18n KEY resolved to the active locale — a read-only teaching line
  // shown next to the recommendation. Derived from real board facts by shared/analysis.js.
  const reason = explained && explained.explanation ? t(explained.explanation.ko) : "";

  if (suggestion.type === "discard_dead") {
    setFlashMessage(t("hint.discard", { card: cardLabel }));
    announcePolite(t("hint.discardAnnounce", { card: cardLabel }));
    showHintCallout(t("hint.callout.discard", { card: cardLabel }), suggestion.cardId);
  } else {
    const targetIndex = clientState.legalTargets.indexOf(suggestion.targetCellId);
    if (targetIndex >= 0) {
      clientState.keyboardBoardIndex = targetIndex;
    }
    const cell = clientState.game?.board?.find((entry) => entry.id === suggestion.targetCellId);
    const cellLabel = cell?.label || t("hint.fallbackCell");
    const reasonSuffix = reason ? ` · ${reason}` : "";
    setFlashMessage(t("hint.place", { card: cardLabel, cell: cellLabel, reason: reasonSuffix }));
    announcePolite(t("hint.placeAnnounce", { card: cardLabel, cell: cellLabel, reason: reasonSuffix }));
    showHintCallout(t("hint.callout.place", { card: cardLabel, reason: reasonSuffix }), suggestion.cardId);
  }
  playSound("select");
  triggerHaptic([8]);
  render();
}

// The engine declares the winner only after the turn's discard and draw (finishTurnAfterDraw in
// shared/game-core.js). When this move completed the winning sequence, take those two steps for
// the player: the game then ends at once on every screen, instead of a 2:0 board that waits for
// two more taps (and hangs if the winner closes the tab). Same messages the buttons send, so
// rules, replays and the server are unchanged.
let autoFinishKey = "";
function maybeAutoFinishWinningTurn() {
  const game = clientState.game;
  const pending = clientState.pendingStep;
  const me = yourPlayer();
  if (!game || game.phase !== "playing" || !pending || !me || pending.seatIndex !== clientState.yourSeatIndex) return;
  if ((game.scores?.[me.team] ?? 0) < REQUIRED_SEQUENCES) return;
  const key = `${pending.type}:${pending.cardId ?? ""}:${game.discardCount ?? ""}:${game.deckCount ?? ""}`;
  if (autoFinishKey === key) return;
  autoFinishKey = key;
  // The discard waits for the sequence cascade (SEQUENCE_CASCADE_MS) to play.
  window.setTimeout(() => {
    if (clientState.pendingStep?.type === "discard") {
      discardToPile();
    } else if (clientState.pendingStep?.type === "draw") {
      drawFromDeck();
    }
  }, pending.type === "discard" ? 1100 : 300);
}

// The hint's explanation, floated just above the hand. The board toast cannot carry it: it is
// hidden while a card is selected so it never covers the targets, and the hint selects a card.
// aria-hidden because the flash message / announcePolite above already speak it.
const HINT_CALLOUT_MS = 6000;
let hintCallout = null;
let hintCalloutCardId = null;
let hintCalloutTimer = 0;

function showHintCallout(text, cardId) {
  if (!text || !isGameChromeActive()) return;
  if (!hintCallout) {
    hintCallout = document.createElement("div");
    hintCallout.className = "hint-callout";
    hintCallout.setAttribute("aria-hidden", "true");
    hintCallout.hidden = true;
    document.body.append(hintCallout);
  }
  hintCallout.textContent = text;
  hintCalloutCardId = cardId;
  hintCallout.hidden = false;
  positionHintCallout();
  window.clearTimeout(hintCalloutTimer);
  hintCalloutTimer = window.setTimeout(hideHintCallout, HINT_CALLOUT_MS);
}

function positionHintCallout() {
  if (!hintCallout || hintCallout.hidden) return;
  const rect = document.querySelector(".hand-panel")?.getBoundingClientRect();
  if (!rect || rect.width <= 0) {
    hideHintCallout();
    return;
  }
  hintCallout.style.left = `${Math.round(rect.left + 6)}px`;
  hintCallout.style.width = `${Math.round(rect.width - 12)}px`;
  hintCallout.style.bottom = `${Math.round(window.innerHeight - rect.top + 6)}px`;
}

function hideHintCallout() {
  window.clearTimeout(hintCalloutTimer);
  hintCalloutCardId = null;
  if (hintCallout) hintCallout.hidden = true;
}

// Called from render(): the callout belongs to the hinted selection only.
function syncHintCallout() {
  if (!hintCallout || hintCallout.hidden) return;
  if (clientState.selectedCardId !== hintCalloutCardId || clientState.pendingStep || !isYourTurn() || !isGameChromeActive()) {
    hideHintCallout();
  } else {
    positionHintCallout();
  }
}

function updateHintButton() {
  if (!refs.hintBtn) return;
  refs.hintBtn.hidden = !canShowHint();
}

function selectFirstUsefulCard() {
  if (!canChooseCard()) {
    return;
  }

  const hand = yourHand();
  if (hand.length === 0) {
    return;
  }

  const team = yourPlayer()?.team;
  let index = hand.findIndex((card) => getLegalTargets(clientState.game, card, team).length > 0);
  if (index === -1) {
    index = 0;
  }
  clientState.keyboardHandIndex = index;
  clientState.selectedCardId = hand[index].id;
  computeSelectionState();
  playSound("select");
  triggerHaptic([8]);
  render();
}

function playFirstAvailableTarget() {
  if (!canChooseCard()) {
    return;
  }

  const card = selectedCard();
  if (!card) {
    selectFirstUsefulCard();
    return;
  }

  if (clientState.legalTargets.length > 0) {
    animateCardToPoint(card.id, pointForBoardCell(clientState.legalTargets[0]), "board");
    if (!playJackFeedback(card)) {
      playSound("tap");
    }
    sendSocket({
      type: "play_card",
      cardId: card.id,
      targetCellId: clientState.legalTargets[0],
    });
    return;
  }

  if (card.action === "normal") {
    animateCardToElement(card.id, refs.discardPileBtn, "discard");
    playSound("tap");
    sendSocket({
      type: "discard_dead",
      cardId: card.id,
    });
  }
}

function discardToPile() {
  if (!canUseDiscardPile()) {
    return;
  }
  triggerPileMotion(refs.discardPileBtn);
  playSound("place");
  triggerHaptic([10, 18]);
  sendSocket({ type: "discard_to_pile" });
}

function drawFromDeck() {
  if (!canUseDeckPile()) {
    return;
  }
  triggerPileMotion(refs.deckPileBtn);
  playSound("select");
  triggerHaptic([8, 18, 8]);
  sendSocket({ type: "draw_from_deck" });
}

function cardButtonById(cardId) {
  return refs.handContainer.querySelector(`[data-card-id="${cardId}"]`);
}

function pointForElementCenter(element) {
  const rect = element.getBoundingClientRect();
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
  };
}

function pointForBoardCell(cellId) {
  const box = canvas.getBoundingClientRect();
  const cellSize = box.width / BOARD_SIZE;
  const row = Math.floor(cellId / BOARD_SIZE);
  const col = cellId % BOARD_SIZE;
  return {
    x: box.left + col * cellSize + cellSize / 2,
    y: box.top + row * cellSize + cellSize / 2,
  };
}

function triggerPileMotion(element) {
  if (!element || prefersReducedMotion()) {
    return;
  }
  element.classList.remove("stack-motion");
  element.getBoundingClientRect();
  element.classList.add("stack-motion");
  window.setTimeout(() => element.classList.remove("stack-motion"), 520);
}

function animateCardToPoint(cardId, targetPoint, mode = "board") {
  const source = cardButtonById(cardId);
  if (!source || !targetPoint || prefersReducedMotion()) {
    return;
  }

  const rect = source.getBoundingClientRect();
  const clone = source.cloneNode(true);
  const deltaX = targetPoint.x - (rect.left + rect.width / 2);
  const deltaY = targetPoint.y - (rect.top + rect.height / 2);
  clone.classList.add("card-flight", `to-${mode}`);
  clone.style.left = `${rect.left}px`;
  clone.style.top = `${rect.top}px`;
  clone.style.width = `${rect.width}px`;
  clone.style.height = `${rect.height}px`;
  clone.style.setProperty("--flight-x", `${deltaX}px`);
  clone.style.setProperty("--flight-y", `${deltaY}px`);
  clone.style.setProperty("--flight-mid-x", `${deltaX * 0.46}px`);
  clone.style.setProperty("--flight-mid-y", `${deltaY * 0.46 - 96}px`);
  clone.style.setProperty("--flight-touch-x", `${deltaX * 0.9}px`);
  clone.style.setProperty("--flight-touch-y", `${deltaY * 0.9 - 12}px`);
  // Duration is captured once at launch so an expiring fast-play window cannot retime an
  // animation mid-flight.
  const durationMs = Math.round(CARD_FLIGHT_MS * animationTempo());
  clone.style.setProperty("--flight-duration", `${durationMs}ms`);
  lastFlightDurationMs = durationMs;
  document.body.appendChild(clone);

  window.setTimeout(() => clone.remove(), durationMs + 80);
}

function animateCardToElement(cardId, element, mode = "pile") {
  if (!element) {
    return;
  }
  animateCardToPoint(cardId, pointForElementCenter(element), mode);
  triggerPileMotion(element);
}

// Cache the MediaQueryList rather than re-querying each call. matchMedia is cheap (~µs) but
// the cached form lets every motion site funnel through one signal — easier to grep, easier
// to swap to an event-driven model later if a feature ever needs to react to a live OS-level
// reduced-motion toggle. The stale-fallback branch returns a synthetic { matches: false } so
// the helper still works in non-browser test runners that lack matchMedia.
const REDUCED_MOTION_QUERY =
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)")
    : { matches: false };

function prefersReducedMotion() {
  return REDUCED_MOTION_QUERY.matches === true;
}

function triggerScoreFlash(teamClass) {
  const row = document.querySelector(`.score-row.${teamClass}`);
  if (!row || prefersReducedMotion()) {
    return;
  }
  row.classList.remove("score-flash");
  row.getBoundingClientRect();
  row.classList.add("score-flash");
  window.setTimeout(() => row.classList.remove("score-flash"), 1200);
}

function registerChipPlacementAnim(cellId) {
  if (cellId == null) return;
  // Sound + haptic fire at the IMPACT moment (~70% into the animation, when the
  // chip lands on the board), not at click time. This decouples the audible
  // "thud" from the network round-trip and makes the chip feel like it weighs
  // something — the player hears it land, not click. For reduced-motion users
  // the animation is skipped but the audio/haptic still play immediately.
  const reducedMotion = prefersReducedMotion();
  const durationMs = Math.round(CHIP_PLACE_ANIM_MS * animationTempo());
  lastChipPlaceDurationMs = durationMs;
  const impactDelay = reducedMotion ? 0 : durationMs * 0.7;
  window.setTimeout(() => {
    playSound("chipDrop");
    triggerHaptic(HAPTIC.HEAVY);
  }, impactDelay);
  if (reducedMotion) {
    return;
  }
  clientState.chipPlacementAnim = {
    cellId,
    startedAt: performance.now(),
    durationMs,
  };
  scheduleChipAnimFrame();
}

function registerChipRemovalAnim(cellId, team) {
  if (cellId == null || !team || prefersReducedMotion()) {
    return;
  }
  const durationMs = Math.round(CHIP_REMOVE_ANIM_MS * animationTempo());
  lastChipRemoveDurationMs = durationMs;
  clientState.chipRemovalAnim = {
    cellId,
    team,
    startedAt: performance.now(),
    durationMs,
  };
  scheduleChipAnimFrame();
}

function scheduleChipAnimFrame() {
  if (chipAnimFrameId != null) {
    return;
  }
  chipAnimFrameId = window.requestAnimationFrame(() => {
    chipAnimFrameId = null;
    const place = clientState.chipPlacementAnim;
    const remove = clientState.chipRemovalAnim;
    const cascade = clientState.sequenceCascade;
    const wash = clientState.victoryWash;
    if (!place && !remove && !cascade && !wash) {
      return;
    }
    const now = performance.now();
    if (place && now - place.startedAt >= (place.durationMs || CHIP_PLACE_ANIM_MS)) {
      clientState.chipPlacementAnim = null;
    }
    if (remove && now - remove.startedAt >= (remove.durationMs || CHIP_REMOVE_ANIM_MS)) {
      clientState.chipRemovalAnim = null;
    }
    if (cascade && now - cascade.startedAt >= SEQUENCE_CASCADE_MS) {
      clientState.sequenceCascade = null;
    }
    if (wash && now - wash.startedAt >= VICTORY_WASH_MS) {
      clientState.victoryWash = null;
    }
    drawBoard();
    if (
      clientState.chipPlacementAnim ||
      clientState.chipRemovalAnim ||
      clientState.sequenceCascade ||
      clientState.victoryWash
    ) {
      scheduleChipAnimFrame();
    }
  });
}

function registerSequenceCascade(cells, team) {
  if (!Array.isArray(cells) || cells.length === 0 || !team) {
    return;
  }
  // Sound + haptic fire regardless of reduced-motion (they're not visually disturbing
  // and they're the most-important game audio cue). Visual cascade is the part that
  // skips for reduced-motion users — score-row flash already covers that branch.
  playSound("sequence");
  triggerHaptic(HAPTIC.SEQUENCE);
  if (prefersReducedMotion()) {
    return;
  }
  clientState.sequenceCascade = {
    cells: [...cells],
    team,
    startedAt: performance.now(),
  };
  scheduleChipAnimFrame();
}

function registerVictoryWash(team) {
  if (!team) return;
  // Sound + haptic are fired by the caller (playSnapshotSound branch) so they always run
  // even under reduced-motion. This function is purely the canvas wash visual.
  if (prefersReducedMotion()) return;
  clientState.victoryWash = {
    team,
    startedAt: performance.now(),
  };
  scheduleChipAnimFrame();
}

function scheduleTargetPulseFrame() {
  if (prefersReducedMotion() || targetPulseFrameId != null || !clientState.selectedCardId || clientState.legalTargets.length === 0) {
    return;
  }
  targetPulseFrameId = window.requestAnimationFrame(() => {
    targetPulseFrameId = null;
    if (clientState.selectedCardId && clientState.legalTargets.length > 0) {
      drawBoard();
      scheduleTargetPulseFrame();
    }
  });
}

function stopTargetPulseFrame() {
  if (targetPulseFrameId != null) {
    window.cancelAnimationFrame(targetPulseFrameId);
    targetPulseFrameId = null;
  }
}

function renderSeatCards() {
  refs.seatGrid.replaceChildren();
  const totalSeats = displayRequiredPlayerCount();
  const seats = clientState.seats.length
    ? clientState.seats
    : Array.from({ length: totalSeats }, (_, seatIndex) => ({
        seatIndex,
        team: seatIndex % 2 === 0 ? "A" : "B",
        teamName: TEAM_META[seatIndex % 2 === 0 ? "A" : "B"].name,
        occupied: false,
        connected: false,
        name: "",
      }));

  const currentSeatIndex = clientState.game?.currentSeatIndex;
  const isPlayingPhase = clientState.game?.phase === "playing" && !clientState.game?.winner;
  for (const seat of seats) {
    const teamName = TEAM_LABELS[seat.team] || seat.teamName;
    const article = document.createElement("article");
    article.className = `seat-card ${seat.team === "A" ? "ruby" : "cobalt"}`;
    if (seat.seatIndex === clientState.yourSeatIndex) {
      article.classList.add("you");
    }
    if (seat.seatIndex === clientState.botThinkingSeatIndex) {
      article.classList.add("thinking");
    }
    // aria-current="true" exposes "this seat is taking its turn right now" to assistive
    // tech without forcing a focus change. The visual ".thinking" / board-canvas highlight
    // covers sighted users; this covers everyone else. Only set during the playing phase
    // (lobby/finished have no meaningful "current" seat).
    if (isPlayingPhase && seat.seatIndex === currentSeatIndex) {
      article.setAttribute("aria-current", "true");
    }

    const isThinking = seat.seatIndex === clientState.botThinkingSeatIndex;
    const statusClass = isThinking ? "thinking" : seat.isBot ? "bot" : seat.connected ? "online" : seat.occupied ? "offline" : "";
    const statusLabel = isThinking
      ? t("seat.thinking")
      : seat.isBot
        ? t("seat.bot")
        : seat.connected
          ? t("seat.online")
          : seat.occupied
            ? t("seat.offline")
            : t("seat.empty");

    const title = document.createElement("div");
    title.className = "seat-title";
    const seatLabel = document.createElement("span");
    seatLabel.textContent = t("seat.number", { n: seat.seatIndex + 1 });
    const teamLabelEl = document.createElement("span");
    teamLabelEl.textContent = teamName;
    title.append(seatLabel, teamLabelEl);

    const nameEl = document.createElement("strong");
    nameEl.textContent = displayName(seat.name) || t("status.waiting");

    const statusEl = document.createElement("span");
    statusEl.className = `seat-status ${statusClass}`;
    statusEl.textContent = statusLabel;

    article.append(title, nameEl, statusEl);
    refs.seatGrid.appendChild(article);
  }
}

function cardActionLabel(card) {
  if (card.action === "placeWild") {
    return t("hand.kindWild");
  }
  if (card.action === "remove") {
    return t("hand.kindRemove");
  }
  return t("hand.kindNormal");
}


// Build the card face as a DOM element rather than an HTML string. Every textual field uses
// textContent so a future change that lets a card label flow from user input cannot smuggle
// HTML, and the inline pip positioning that used to live in a `style="..."` attribute is now
// applied via style.setProperty() — both safer under strict CSP/Trusted Types.
function buildCardFace(card, colorClass) {
  const face = document.createElement("span");
  face.setAttribute("aria-hidden", "true");

  if (card.rank === "J") {
    const isWild = card.action === "placeWild";
    face.className = `card-face jack ${colorClass}`;
    const frame = document.createElement("span");
    frame.className = "jack-frame";
    const crown = document.createElement("span");
    crown.className = "jack-crown";
    crown.textContent = card.suit;
    const j = document.createElement("strong");
    j.textContent = "J";
    const sigil = document.createElement("span");
    sigil.className = "jack-sigil";
    sigil.textContent = isWild ? "★" : "✕";
    const title = document.createElement("small");
    title.textContent = t(isWild ? "hand.jackWildShort" : "hand.jackCutShort");
    frame.append(crown, j, sigil, title);
    face.appendChild(frame);
    return face;
  }

  if (COURT_RANKS.has(card.rank)) {
    face.className = `card-face court ${colorClass}`;
    const frame = document.createElement("span");
    frame.className = "court-frame";
    // Iconic chess-piece glyph — matches the canvas board's court face so the hand
    // and the board share the same "this is a royal" visual cue (K=♔ Q=♕ J=♘).
    const icon = document.createElement("span");
    icon.className = "court-icon";
    icon.textContent = card.rank === "K" ? "♔" : card.rank === "Q" ? "♕" : "♘";
    const rank = document.createElement("strong");
    rank.textContent = card.rank;
    const bottom = document.createElement("span");
    bottom.className = "court-band bottom";
    bottom.textContent = card.suit;
    frame.append(icon, rank, bottom);
    face.appendChild(frame);
    return face;
  }

  face.className = `card-face ${colorClass}`;
  for (const pip of pipLayoutForRank(card.rank)) {
    const span = document.createElement("span");
    span.className = "face-pip";
    span.textContent = card.suit;
    span.style.setProperty("--pip-x", `${pip.x}%`);
    span.style.setProperty("--pip-y", `${pip.y}%`);
    span.style.setProperty("--pip-rotate", pip.flip ? "180deg" : "0deg");
    span.style.setProperty("--pip-scale", String(pip.scale || 1));
    face.appendChild(span);
  }
  return face;
}

// Build a hand placeholder card via DOM API instead of innerHTML — keeps the strict CSP
// (require-trusted-types-for 'script') boundary clean and removes any chance of HTML
// interpolation accidentally embedding user-derived strings.
function buildHandPlaceholder(className, title, body) {
  const div = document.createElement("div");
  div.className = className;
  const strong = document.createElement("strong");
  strong.textContent = title;
  const span = document.createElement("span");
  span.textContent = body;
  div.appendChild(strong);
  div.appendChild(span);
  return div;
}

function renderHand() {
  refs.handContainer.replaceChildren();
  const hand = yourHand();

  if (!clientState.roomCode) {
    refs.handContainer.appendChild(buildHandPlaceholder("card-hidden", t("turn.notInRoom"), t("hand.placeholder.noRoomBody")));
    return;
  }

  if (!clientState.game) {
    refs.handContainer.appendChild(
      buildHandPlaceholder("card-hidden", t("hand.placeholder.waitingTitle"), t("hand.placeholder.waitingBody", { n: requiredPlayerCount() }))
    );
    return;
  }

  if (clientState.yourRole === "spectator") {
    refs.handContainer.appendChild(
      buildHandPlaceholder(
        "card-hidden spectator-hand",
        t("hand.placeholder.spectatorTitle"),
        t("hand.placeholder.spectatorBody")
      )
    );
    return;
  }

  if (hand.length === 0) {
    refs.handContainer.appendChild(
      buildHandPlaceholder("card-hidden", t("hand.placeholder.emptyTitle"), t("hand.placeholder.emptyBody"))
    );
    return;
  }

  hand.forEach((card, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "card-button";
    button.dataset.action = card.action;
    button.dataset.cardId = String(card.id);
    button.dataset.rank = card.rank;
    button.dataset.suit = card.suit;
    if (clientState.selectedCardId === card.id) {
      button.classList.add("selected");
    }
    if (index === clientState.keyboardHandIndex) {
      button.classList.add("focused");
    }
    button.disabled = !canChooseCard();
    button.addEventListener("click", (event) => {
      setSelectedCard(card.id);
      // Chosen from the keyboard (detail 0): the next step is a cell, so focus the board,
      // where the arrow keys move the cursor and Enter places the chip.
      if (event.detail === 0 && clientState.selectedCardId === card.id && clientState.legalTargets.length > 0) {
        canvas.focus({ preventScroll: true });
      }
    });

    const targets = getLegalTargets(clientState.game, card, yourPlayer()?.team);
    // A dead card (both of its cells taken) is dimmed and tagged on every viewport: the text
    // that said so (.card-action) is hidden during play.
    const dead = card.action === "normal" && targets.length === 0;
    button.classList.toggle("dead", dead);
    button.setAttribute("aria-pressed", String(clientState.selectedCardId === card.id));
    button.setAttribute(
      "aria-label",
      t(dead ? "hand.aria.dead" : card.action === "placeWild" ? "hand.aria.wild" : card.action === "remove" ? "hand.aria.remove" : "hand.aria.normal", {
        card: card.label,
        n: targets.length,
      })
    );
    const colorClass = card.isRed ? "red" : "black";
    button.append(
      buildCardCorner("card-corner top", colorClass, card.rank, card.suit),
      buildCardFace(card, colorClass),
      buildCardCorner("card-corner bottom", colorClass, card.rank, card.suit),
      buildCardLabel("card-targets", String(targets.length)),
      buildCardLabel("card-action", dead ? `${cardActionLabel(card)} · ${t("hand.deadTag")}` : cardActionLabel(card)),
      buildCardLabel("card-note", card.note)
    );
    if (dead) {
      button.append(buildCardLabel("card-dead-tag", t("hand.deadTag")));
    }
    refs.handContainer.appendChild(button);
  });
}

// Build a card corner badge (rank + suit) via DOM API. Same shape as the previous template
// literal — every text field goes through textContent so even a typo in the data structure
// cannot inject markup.
function buildCardCorner(baseClass, colorClass, rank, suit) {
  const span = document.createElement("span");
  span.className = `${baseClass} ${colorClass}`;
  const rankEl = document.createElement("strong");
  rankEl.textContent = rank;
  const suitEl = document.createElement("small");
  suitEl.textContent = suit;
  span.append(rankEl, suitEl);
  return span;
}

function buildCardLabel(className, text) {
  const span = document.createElement("span");
  span.className = className;
  span.textContent = text;
  return span;
}

// BCP 47 tag for Intl formatting in the active locale (Korean keeps its exact ko-KR output).
function intlLocale() {
  return activeLocale() === "en" ? "en-US" : "ko-KR";
}

function formatHistoryTime(value) {
  if (!value) {
    return t("history.justNow");
  }
  try {
    return new Intl.DateTimeFormat(intlLocale(), {
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(value));
  } catch {
    return t("history.justNow");
  }
}

function formatMatchDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const totalSeconds = Math.max(1, Math.round(ms / 1000));
  if (totalSeconds < 60) return t("time.seconds", { s: totalSeconds });
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds > 0 ? t("time.minutesSeconds", { m: minutes, s: seconds }) : t("time.minutes", { m: minutes });
}

// ---- 가이드 플레이(튜토리얼) 컨트롤러 ----
// The step script/machine live in client/tutorial.js; this block owns the DOM glue:
// coach bubble, spotlight classes, entry points, and the storage flag.
const TUTORIAL_SPOTLIGHT_TARGETS = {
  hand: () => refs.handContainer,
  board: () => canvas,
  discard: () => refs.discardPileBtn,
  deck: () => refs.deckPileBtn,
};
let tutorialSpotlitElement = null;

function clearTutorialSpotlight() {
  if (tutorialSpotlitElement) {
    tutorialSpotlitElement.classList.remove("tutorial-spotlight");
    tutorialSpotlitElement = null;
  }
}

function applyTutorialSpotlight(targetKey) {
  clearTutorialSpotlight();
  const element = targetKey ? TUTORIAL_SPOTLIGHT_TARGETS[targetKey]?.() : null;
  if (element) {
    element.classList.add("tutorial-spotlight");
    tutorialSpotlitElement = element;
  }
}

// Paints the coach bubble for one step; also called by applyLocale() for the active step.
function renderTutorialStep(step, index) {
  if (!refs.tutorialBubble) return;
  refs.tutorialBubble.hidden = false;
  if (refs.tutorialStepKicker) {
    refs.tutorialStepKicker.textContent = `${index + 1} / ${TUTORIAL_STEPS.length}`;
  }
  if (refs.tutorialTitle) {
    refs.tutorialTitle.textContent = step.title;
  }
  if (refs.tutorialBody) {
    refs.tutorialBody.textContent = step.body;
  }
  if (refs.tutorialNextBtn) {
    // State-gated steps advance from real play; showing 다음 there would let players
    // click past the action they are being taught.
    refs.tutorialNextBtn.hidden = step.advance !== "manual";
    refs.tutorialNextBtn.textContent = index === TUTORIAL_STEPS.length - 1 ? t("tutorial.finish") : t("tutorial.next");
  }
  applyTutorialSpotlight(step.spotlight);
}

const tutorialMachine = createTutorialMachine({
  onStepChange(step, index) {
    renderTutorialStep(step, index);
  },
  onComplete(reason) {
    if (refs.tutorialBubble) {
      refs.tutorialBubble.hidden = true;
    }
    clearTutorialSpotlight();
    safeLocalStorage.set(STORAGE_KEYS.tutorialDone, "true");
    updateTutorialEntryPoints();
    setFlashMessage(
      reason === "skipped"
        ? t("tutorial.skippedFlash")
        : t("tutorial.completedFlash")
    );
    render();
  },
});

function isTutorialDone() {
  return safeLocalStorage.get(STORAGE_KEYS.tutorialDone) === "true";
}

function updateTutorialEntryPoints() {
  if (refs.welcomeTutorialBtn) {
    refs.welcomeTutorialBtn.title = isTutorialDone()
      ? t("home.guide.titleDone")
      : t("home.guide.title");
  }
}

function startTutorial() {
  closeHelpModal();
  startOfflineSolo({ tutorial: true });
  tutorialMachine.start();
  render();
}

function normalizeDailyChallengeMeta(raw) {
  if (!raw || typeof raw !== "object") return null;
  const dateKey = typeof raw.dateKey === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.dateKey) ? raw.dateKey : null;
  const number = Number(raw.number);
  if (!dateKey || !Number.isFinite(number) || number < 1) return null;
  return { dateKey, number: Math.trunc(number) };
}

// Local-mode finish recorder: the runtime prepends one match-history entry per finished
// game with a strictly increasing matchNumber, so "newest entry number grew" is the
// finish edge. Solo stats count every local game; daily results additionally freeze the
// first completion per date (recordDailyResult semantics).
function maybeRecordLocalSoloResult() {
  if (!clientState.localMode) return;
  const latest = clientState.matchHistory[0];
  if (!latest || !Number.isFinite(latest.matchNumber)) return;
  if (latest.matchNumber <= lastRecordedLocalMatchNumber) return;
  lastRecordedLocalMatchNumber = latest.matchNumber;
  // Offer the just-finished game as a saveable replay. Validated defensively so only a
  // sound, reproducible record ever reaches the save/playback path.
  pendingReplayToSave = validateReplayRecord(latest.replay);
  pendingReplaySaved = false;
  if (latest.tutorial === true) {
    // Guided practice games are deliberately excluded from solo stats and daily records.
    return;
  }
  const won = latest.winner === "A";
  const difficulty = latest.botDifficulty || clientState.botDifficulty;
  // Solo-mode (puzzle / gauntlet / survival / time-attack) completion is recorded on its own
  // track (stars / mode bests + a mode-tagged progression feed) and returns early, keeping the
  // plain-solo/daily stats path below unchanged.
  if (latest.soloMode) {
    recordSoloModeResult({ ...latest, mode: latest.soloMode }, won, difficulty);
    return;
  }
  soloStatsCache = recordSoloResult(soloStatsCache, {
    difficulty,
    won,
  });
  safeLocalStorage.set(STORAGE_KEYS.soloStats, JSON.stringify(soloStatsCache));
  let dailyStreakForProgression = 0;
  if (latest.daily?.dateKey) {
    dailyResultsCache = recordDailyResult(dailyResultsCache, latest.daily.dateKey, {
      won,
      durationMs: latest.durationMs,
    });
    safeLocalStorage.set(STORAGE_KEYS.dailyResults, JSON.stringify(dailyResultsCache));
    const streak = computeDailyStreak(dailyResultsCache, dailyDateKey());
    dailyStreakForProgression = streak.current;
    announcePolite(
      won
        ? t("daily.recorded.won", { n: latest.daily.number, streak: streak.current })
        : t("daily.recorded.done", { n: latest.daily.number })
    );
  }
  // Progression spine: every non-tutorial local finish feeds the offline rating/xp/level +
  // audited achievements. applyMatchResult is pure and returns the newly-unlocked achievement ids
  // for the non-blocking toast + level-up flash.
  recordProgressionResult({
    difficulty,
    won,
    mode: latest.daily?.dateKey ? "daily" : "solo",
    durationMs: latest.durationMs,
    dailyStreak: dailyStreakForProgression,
  });
}

// Record a finished SOLO-MODE match (puzzle / gauntlet / survival / time-attack). Updates the
// mode's own offline progress (stars / bests), feeds Phase 2 progression with the mode tag (a
// mode multiplier + puzzle-complete achievement hook), and stages the mode-specific share text.
// No gameplay-affecting unlock — purely cosmetic/record-keeping (free-tier, fairness-preserving).
function recordSoloModeResult(latest, won, difficulty) {
  const mode = latest.mode;
  const kind = typeof mode.kind === "string" ? mode.kind : "";
  let progressionMode = "solo";
  let puzzlePackCompleted = false;
  let campaignChapterCleared = false;
  let campaignCompleted = false;
  let puzzleRushMedal = "none";
  let queuedModeLaunch = null;

  if (kind === "puzzle") {
    const puzzle = loadPuzzle(mode.puzzleId);
    if (puzzle) {
      // The player's own solving moves are exactly the recorded replay move count (the setup
      // prefix is not captured). Score into stars and keep only the best per puzzle.
      const moves = Array.isArray(latest.replay?.moves) ? latest.replay.moves.length : 0;
      const scored = scorePuzzleAttempt(puzzle, { moves, won });
      const previousStars = puzzleProgressCache[puzzle.id] || 0;
      if (scored.stars > previousStars) {
        puzzleProgressCache = { ...puzzleProgressCache, [puzzle.id]: scored.stars };
        safeLocalStorage.set(STORAGE_KEYS.puzzleProgress, JSON.stringify(puzzleProgressCache));
      }
      progressionMode = "puzzle";
      puzzlePackCompleted = isPuzzlePackComplete(puzzle.packId);
      // Campaign is derived purely from puzzle stars: recompute and detect a NEWLY-cleared chapter
      // or a NEWLY-completed campaign so the matching achievement + flash fire exactly once. This is
      // progress-based (never paid/time-gated) and free-tier (all client-side).
      const beforeCampaign = campaignProgressCache;
      campaignProgressCache = computeCampaignProgress(puzzleProgressCache);
      persistCampaignProgress();
      campaignChapterCleared = campaignProgressCache.clearedChapters > beforeCampaign.clearedChapters;
      campaignCompleted = campaignProgressCache.completed && !beforeCampaign.completed;
      if (campaignChapterCleared) {
        const clearedChapter = CAMPAIGN_CHAPTERS[campaignProgressCache.clearedChapters - 1];
        if (clearedChapter) {
          announcePolite(t("modes.campaignChapterClearFlash", { name: t(`chapter.name.${clearedChapter.packId}`) }));
        }
      }
      if (campaignCompleted) {
        announcePolite(t("modes.campaignCompleteFlash"));
      }
      pendingModeShare = {
        kind: "puzzle",
        packId: puzzle.packId,
        puzzleId: puzzle.id,
        packKo: packLabel(puzzle.packId, "ko"),
        puzzleKo: t(`puzzle.name.${puzzle.id}`),
        stars: scored.stars,
        par: scored.par,
        moveCount: scored.moveCount,
      };
      announcePolite(
        won
          ? t("modes.puzzleSolvedFlash", { stars: String(scored.stars) })
          : t("modes.puzzleFailedFlash")
      );
    }
  } else if (kind === "puzzleRush") {
    // A puzzle-rush STAGE is one puzzle finish. Score its stars, advance the run state, and (when
    // the run finishes) record the best medal + fire the puzzle-rush-gold hook. The rush also feeds
    // the same per-puzzle star progress + campaign derivation as a normal puzzle solve.
    progressionMode = "puzzle";
    const rushPuzzle = mode.puzzleId ? loadPuzzle(mode.puzzleId) : null;
    let stageStars = 0;
    if (rushPuzzle) {
      const moves = Array.isArray(latest.replay?.moves) ? latest.replay.moves.length : 0;
      const scored = scorePuzzleAttempt(rushPuzzle, { moves, won });
      stageStars = scored.stars;
      const previousStars = puzzleProgressCache[rushPuzzle.id] || 0;
      if (scored.stars > previousStars) {
        puzzleProgressCache = { ...puzzleProgressCache, [rushPuzzle.id]: scored.stars };
        safeLocalStorage.set(STORAGE_KEYS.puzzleProgress, JSON.stringify(puzzleProgressCache));
      }
      const beforeCampaign = campaignProgressCache;
      campaignProgressCache = computeCampaignProgress(puzzleProgressCache);
      persistCampaignProgress();
      campaignChapterCleared = campaignProgressCache.clearedChapters > beforeCampaign.clearedChapters;
      campaignCompleted = campaignProgressCache.completed && !beforeCampaign.completed;
    }
    const advanced = advancePuzzleRush(mode.run, { stars: stageStars, won });
    if (advanced.finished) {
      const rushScore = scorePuzzleRush(advanced);
      if (
        rushScore.stars > modeStatsCache.puzzleRushBestStars ||
        TIME_ATTACK_MEDAL_RANK[rushScore.medal] > TIME_ATTACK_MEDAL_RANK[modeStatsCache.puzzleRushBestMedal]
      ) {
        modeStatsCache = {
          ...modeStatsCache,
          puzzleRushBestStars: Math.max(rushScore.stars, modeStatsCache.puzzleRushBestStars),
          puzzleRushBestMedal:
            TIME_ATTACK_MEDAL_RANK[rushScore.medal] > TIME_ATTACK_MEDAL_RANK[modeStatsCache.puzzleRushBestMedal]
              ? rushScore.medal
              : modeStatsCache.puzzleRushBestMedal,
        };
        safeLocalStorage.set(STORAGE_KEYS.modeStats, JSON.stringify(modeStatsCache));
      }
      puzzleRushMedal = rushScore.medal;
      pendingModeShare = { kind: "puzzleRush", stars: rushScore.stars, maxStars: rushScore.maxStars, medal: rushScore.medal };
      activeModeContext = null;
    } else {
      // Chain straight into the next puzzle in the run (seeded, deterministic order).
      const nextId = currentRushPuzzle(advanced);
      const nextPuzzle = nextId ? loadPuzzle(nextId) : null;
      if (nextPuzzle) {
        activeModeContext = { kind: "puzzleRush", run: advanced, puzzleId: nextPuzzle.id };
        pendingModeShare = null;
        // Defer the launch until after progression is recorded below (see the return-less flow).
        queuedModeLaunch = () => startRushStage(nextPuzzle, advanced);
      }
    }
    announcePolite(
      won ? t("modes.puzzleSolvedFlash", { stars: String(stageStars) }) : t("modes.puzzleFailedFlash")
    );
  } else if (kind === "gauntlet") {
    // A win advances the ladder to the next (harder) stage; a loss or the last stage ends the
    // run. The run state rides in the mode object, so a rematch of a stage keeps its place.
    progressionMode = "gauntlet";
    const advanced = advanceGauntlet(mode.run, { won });
    if (advanced.cleared > modeStatsCache.gauntletBestCleared) {
      modeStatsCache = { ...modeStatsCache, gauntletBestCleared: advanced.cleared };
      safeLocalStorage.set(STORAGE_KEYS.modeStats, JSON.stringify(modeStatsCache));
    }
    const nextStage = advanced.finished ? null : currentGauntletStage(advanced);
    if (nextStage) {
      queuedModeLaunch = () => startGauntletStage(advanced);
      announcePolite(
        t("modes.gauntletNextFlash", { cleared: String(advanced.cleared), tier: statsDifficultyLabel(nextStage.difficulty) })
      );
    } else {
      activeModeContext = null;
      pendingModeShare = { kind: "gauntlet", cleared: advanced.cleared, total: GAUNTLET_TIERS.length };
      announcePolite(
        t(advanced.won ? "modes.gauntletWonFlash" : "modes.gauntletOverFlash", {
          cleared: String(advanced.cleared),
          total: String(GAUNTLET_TIERS.length),
        })
      );
    }
  } else if (kind === "survival") {
    // Each win extends the streak and starts the next seeded game; a loss ends the run.
    const next = recordSurvival(mode.state, won);
    if (next.best > modeStatsCache.survivalBestStreak) {
      modeStatsCache = { ...modeStatsCache, survivalBestStreak: next.best };
      safeLocalStorage.set(STORAGE_KEYS.modeStats, JSON.stringify(modeStatsCache));
    }
    if (next.alive) {
      queuedModeLaunch = () => startSurvivalGame(next);
      announcePolite(t("modes.survivalNextFlash", { streak: String(next.current) }));
    } else {
      activeModeContext = null;
      pendingModeShare = { kind: "survival", best: Math.max(next.best, modeStatsCache.survivalBestStreak) };
      announcePolite(t("modes.survivalOverFlash", { streak: String(next.best) }));
    }
  } else if (kind === "timeAttack") {
    const scored = scoreTimeAttack({ won, durationMs: latest.durationMs });
    if (TIME_ATTACK_MEDAL_RANK[scored.medal] > TIME_ATTACK_MEDAL_RANK[modeStatsCache.timeAttackBestMedal]) {
      modeStatsCache = { ...modeStatsCache, timeAttackBestMedal: scored.medal };
      safeLocalStorage.set(STORAGE_KEYS.modeStats, JSON.stringify(modeStatsCache));
    }
    pendingModeShare = { kind: "timeAttack", medal: scored.medal, durationMs: scored.durationMs };
  }

  recordProgressionResult({
    difficulty,
    won,
    mode: progressionMode,
    durationMs: latest.durationMs,
    puzzlePackCompleted,
    campaignChapterCleared,
    campaignCompleted,
    puzzleRushMedal,
  });

  // Chain into the next stage once this finish is fully recorded. On the next task, not now:
  // this runs inside applyRoomSnapshot, which goes on to install the FINISHED game's snapshot
  // after we return, and that used to overwrite the new stage (a frozen board with no hand).
  if (queuedModeLaunch) {
    window.setTimeout(queuedModeLaunch, 0);
  }
}

// A puzzle pack is "complete" once every puzzle in it has at least 1 star (solved). Drives the
// Phase 2 puzzle-pack-complete achievement hook. Pure read over the progress cache.
function isPuzzlePackComplete(packId) {
  const pack = PUZZLE_PACKS.find((entry) => entry.id === packId);
  if (!pack) return false;
  return pack.puzzles.every((puzzle) => (puzzleProgressCache[puzzle.id] || 0) >= 1);
}

function packLabel(packId, locale) {
  const pack = PUZZLE_PACKS.find((entry) => entry.id === packId);
  if (!pack) return "";
  return locale === "en" ? pack.en : pack.ko;
}

// Applies one finished match to the offline progression state, persists it, and surfaces any
// level-up / achievement unlock with a non-blocking toast. Pure math lives in shared/progression;
// this wrapper is the only place that writes STORAGE_KEYS.progression.
function recordProgressionResult(facts) {
  const previousLevel = progressionCache.level;
  const next = applyMatchResult(progressionCache, { ...facts, now: () => new Date() });
  const newAchievements = Array.isArray(next.newAchievements) ? next.newAchievements : [];
  // Strip the transient newAchievements field before persisting the canonical blob.
  const { newAchievements: _ignored, ...persistable } = next;
  progressionCache = normalizeProgression(persistable);
  safeLocalStorage.set(STORAGE_KEYS.progression, JSON.stringify(progressionCache));
  if (progressionCache.level > previousLevel) {
    showProgressionToast(t("progression.levelUpFlash", { level: String(progressionCache.level) }));
    flashLevelUp();
  }
  for (const id of newAchievements) {
    const label = achievementLabel(id);
    if (label) {
      showProgressionToast(t("progression.achievementUnlocked", { name: label }));
    }
  }
}

function achievementLabel(id) {
  const achievement = ACHIEVEMENTS.find((entry) => entry.id === id);
  if (!achievement) return "";
  return t(`achievement.${id}`);
}

// One-shot level-up glow on the home meta XP bar. Retriggers the keyframe by removing the class,
// forcing a reflow, then re-adding it. Purely decorative: the reduced-motion catch-all in
// styles.css neutralizes the animation for sensitive viewers, and the class is cosmetic-only so it
// never gates any gameplay/logic (does not slow chained play).
function flashLevelUp() {
  const bar = refs.homeMetaXp;
  if (!bar) return;
  bar.classList.remove("leveled");
  // Reading offsetWidth forces a reflow so re-adding the class replays the animation.
  void bar.offsetWidth;
  bar.classList.add("leveled");
}

// Non-blocking progression toast built with createElement + textContent only (SAST-clean: no
// innerHTML/inline handlers). Auto-dismisses; multiple toasts stack in the shared container.
let progressionToastContainer = null;
function showProgressionToast(message) {
  if (!message) return;
  if (!progressionToastContainer) {
    progressionToastContainer = document.createElement("div");
    progressionToastContainer.className = "progression-toast-stack";
    progressionToastContainer.setAttribute("aria-live", "polite");
    document.body.appendChild(progressionToastContainer);
  }
  const toast = document.createElement("div");
  toast.className = "progression-toast";
  toast.textContent = message;
  progressionToastContainer.appendChild(toast);
  window.setTimeout(() => {
    toast.remove();
  }, 4200);
}

// English variants of the pure Korean share builders in shared/daily.js and shared/progression.js
// (their node tests assert the Korean copy, so the builders stay Korean). Same line structure;
// Korean mode still calls the shared builders directly.
function formatShareDuration(durationMs) {
  const totalSeconds = Math.max(0, Math.round(Number(durationMs) / 1000) || 0);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) return t("time.seconds", { s: seconds });
  if (seconds === 0) return t("time.minutes", { m: minutes });
  return t("time.minutesSeconds", { m: minutes, s: seconds });
}

function composeDailyShareText(options) {
  if (activeLocale() !== "en") return formatDailyShareText(options);
  const { number, won, durationMs, streakCurrent = 0, url = "" } = options;
  const result = won ? t("share.daily.won") : t("share.daily.lost");
  const lines = [t("share.daily.headline", { n: number, result, duration: formatShareDuration(durationMs) })];
  if (won && streakCurrent > 1) lines.push(t("share.daily.streak", { n: streakCurrent }));
  if (url) lines.push(url);
  return lines.join("\n");
}

function composeWeeklyShareText(options) {
  if (activeLocale() !== "en") return formatWeeklyShareText(options);
  const { weekKey, wins = 0, played = 0, weekStreak = 0, bestDurationMs = 0, url = "" } = options;
  const lines = [t("share.weekly.headline", { week: weekKey, wins, played })];
  if (weekStreak > 1) lines.push(t("share.weekly.streak", { n: weekStreak }));
  if (wins > 0 && bestDurationMs > 0) lines.push(t("share.weekly.best", { duration: formatShareDuration(bestDurationMs) }));
  if (url) lines.push(url);
  return lines.join("\n");
}

function composeProgressionShareText(options) {
  if (activeLocale() !== "en") return formatProgressionShareText(options);
  const { level = 1, rating = 0, wins = 0, games = 0, url = "" } = options;
  const lines = [t("share.progression.headline", { level, rating })];
  if (games > 0) lines.push(t("share.progression.record", { wins, games }));
  if (url) lines.push(url);
  return lines.join("\n");
}

function composeMetaProfileShareText(options) {
  if (activeLocale() !== "en") return formatMetaProfileShareText(options);
  const { level = 1, rating = 0, rankTitleKo = "", dailyStreakCurrent = 0, achievementsUnlocked = 0, achievementsTotal = 0, url = "" } = options;
  const lines = [t("share.profile.headline", { level, rank: rankTitleKo ? ` · ${rankTitleKo}` : "", rating })];
  if (dailyStreakCurrent > 0) lines.push(t("share.profile.streak", { n: dailyStreakCurrent }));
  if (achievementsTotal > 0) lines.push(t("share.profile.achievements", { unlocked: achievementsUnlocked, total: achievementsTotal }));
  if (url) lines.push(url);
  return lines.join("\n");
}

// Compose + copy the mode-specific ko/en share text for the just-finished solo-mode game. The
// pure ko builders live in shared/solo-modes.js; the en variants are composed here via i18n so
// the module stays a node-testable ko-first builder. SAST-clean (no DOM-string sinks).
async function shareModeResult() {
  const share = pendingModeShare;
  if (!share) return;
  const url = `${PAGES_PUBLIC_URL}?mode=solo`;
  let text = "";
  if (activeLocale() === "en") {
    if (share.kind === "puzzle") {
      const stars = "★".repeat(share.stars) + "☆".repeat(3 - share.stars);
      text = `Sequence Arena puzzle · ${t(`pack.name.${share.packId}`)} · ${t(`puzzle.name.${share.puzzleId}`)}\n${stars} · ${share.moveCount} moves (par ${share.par})\n${url}`;
    } else if (share.kind === "gauntlet") {
      text = `Sequence Arena Gauntlet · cleared ${share.cleared}/${share.total} stages\n${url}`;
    } else if (share.kind === "survival") {
      text = `Sequence Arena Survival · best ${share.best}-win streak\n${url}`;
    } else if (share.kind === "timeAttack") {
      const seconds = Math.max(0, Math.round(share.durationMs / 1000));
      text = `Sequence Arena Time Attack · ${medalLabel(share.medal)} · ${seconds}s\n${url}`;
    } else if (share.kind === "puzzleRush") {
      text = `Sequence Arena Puzzle Rush · ${medalLabel(share.medal)} · ★${share.stars}/${share.maxStars}\n${url}`;
    }
  } else if (share.kind === "puzzle") {
    text = formatPuzzleShareText({ packKo: share.packKo, puzzleKo: share.puzzleKo, stars: share.stars, par: share.par, moveCount: share.moveCount, url });
  } else if (share.kind === "gauntlet") {
    text = formatGauntletShareText({ cleared: share.cleared, total: share.total, url });
  } else if (share.kind === "survival") {
    text = formatSurvivalShareText({ best: share.best, url });
  } else if (share.kind === "timeAttack") {
    text = formatTimeAttackShareText({ medal: share.medal, durationMs: share.durationMs, url });
  } else if (share.kind === "puzzleRush") {
    text = formatPuzzleRushShareText({ stars: share.stars, maxStars: share.maxStars, medal: share.medal, url });
  }
  if (!text) return;
  // Mirrored for ui-regression like the daily share, since clipboard-read is policy-denied.
  window.__sequenceLastModeShareText = text;
  const copied = await writeToClipboard(text);
  setFlashMessage(copied ? t("share.modeCopied") : t("share.shareFailed"));
  if (copied) {
    playSound("tap");
  }
  render();
}

async function shareDailyResult() {
  const daily = clientState.dailyChallenge;
  if (!daily) return;
  const entry = dailyResultsCache[daily.dateKey];
  if (!entry) {
    setFlashMessage(t("daily.shareUnavailable"));
    render();
    return;
  }
  // Streak is computed against the challenge's own date so a result shared just after
  // local midnight still describes the day it was earned.
  const streak = computeDailyStreak(dailyResultsCache, daily.dateKey);
  const text = composeDailyShareText({
    number: daily.number,
    won: entry.won,
    durationMs: entry.durationMs,
    streakCurrent: streak.current,
    // ?mode=daily lands recipients straight in the same dated puzzle.
    url: `${PAGES_PUBLIC_URL}?mode=daily`,
  });
  // Mirrored for ui-regression: the server's Permissions-Policy intentionally denies
  // clipboard-read, so tests verify the composed text here instead of reading it back.
  window.__sequenceLastDailyShareText = text;
  const copied = await writeToClipboard(text);
  setFlashMessage(copied ? t("share.dailyCopied") : t("share.shareFailed"));
  if (copied) {
    playSound("tap");
  }
  render();
}

function renderDailySurfaces() {
  const todayKey = dailyDateKey();
  const number = dailyChallengeNumber(todayKey);
  const todayEntry = dailyResultsCache[todayKey] || null;
  const streak = computeDailyStreak(dailyResultsCache, todayKey);
  const dailyLabel = todayEntry ? t("home.daily.retryLabel", { n: number }) : t("home.daily.label", { n: number });
  const dailyTitle = todayEntry
    ? t("home.daily.todayTitle", { result: todayEntry.won ? t("home.daily.resultWon") : t("home.daily.resultLost") })
    : t("home.daily.title");
  if (refs.dailyChallengeBtn) {
    // The home entry card keeps its icon/description; only the title span carries the label.
    (refs.dailyChallengeLabel || refs.dailyChallengeBtn).textContent = dailyLabel;
    refs.dailyChallengeBtn.title = dailyTitle;
    refs.dailyChallengeBtn.setAttribute("aria-label", t("home.daily.startAria", { label: dailyLabel }));
  }
  if (refs.homeDailyStreak) {
    refs.homeDailyStreak.hidden = streak.current <= 0;
    refs.homeDailyStreak.textContent = streak.current > 0 ? t("home.daily.streak", { count: String(streak.current) }) : "";
  }
  if (refs.soloStatsStrip) {
    const parts = [];
    if (streak.current > 0) {
      parts.push(t("stats.strip.dailyStreak", { n: streak.current }));
    } else if (streak.best > 0) {
      parts.push(t("stats.strip.bestStreak", { n: streak.best }));
    }
    if (soloStatsCache.games > 0) {
      parts.push(t("stats.strip.soloRecord", { wins: soloStatsCache.wins, losses: soloStatsCache.games - soloStatsCache.wins }));
    }
    refs.soloStatsStrip.hidden = parts.length === 0;
    refs.soloStatsStrip.textContent = parts.join(" · ");
  }
  if (refs.dailyBadge) {
    const active = clientState.localMode && clientState.dailyChallenge;
    refs.dailyBadge.hidden = !active;
    if (active) {
      refs.dailyBadge.textContent = t("daily.badge", { n: clientState.dailyChallenge.number });
    }
  }
  renderHomeMetaCard();
}

function normalizeMatchHistory(rawHistory) {
  if (!Array.isArray(rawHistory)) {
    return [];
  }
  return rawHistory
    .map((entry, index) => {
      if (!entry || typeof entry !== "object") {
        return null;
      }
      const winner = entry.winner === "A" || entry.winner === "B" ? entry.winner : null;
      if (!winner) {
        return null;
      }
      const scoreA = Number(entry.scores?.A);
      const scoreB = Number(entry.scores?.B);
      const winnerName = typeof entry.winnerName === "string" ? entry.winnerName.trim() : "";
      const rawMode = typeof entry.mode === "string" ? entry.mode.trim() : "";
      const finishedAt = typeof entry.finishedAt === "string" ? entry.finishedAt : "";
      const durationMs = Number(entry.durationMs);
      const matchNumber = Number(entry.matchNumber);
      return {
        winner,
        winnerName,
        matchNumber: Number.isFinite(matchNumber) ? matchNumber : index + 1,
        scores: {
          A: Number.isFinite(scoreA) ? Math.max(0, Math.round(scoreA)) : 0,
          B: Number.isFinite(scoreB) ? Math.max(0, Math.round(scoreB)) : 0,
        },
        mode: rawMode || "multiplayer",
        // The local runtime tags puzzle / rush / gauntlet / survival / time-attack games with a
        // mode object. `mode` above keeps only strings, so without this the finish recorder
        // never saw it and every mode game counted as a plain solo game.
        soloMode: entry.mode && typeof entry.mode === "object" && !Array.isArray(entry.mode) ? entry.mode : null,
        finishedAt,
        durationMs: Number.isFinite(durationMs) && durationMs > 0 ? Math.max(0, Math.round(durationMs)) : 0,
        // testMode/botDifficulty power the history mode label, daily powers the per-entry
        // challenge marker and the local finish recorder. All three previously fell out
        // of this whitelist, which left the solo/멀티 label branch in renderHistory dead.
        testMode: typeof entry.testMode === "string" ? entry.testMode : "",
        botDifficulty: typeof entry.botDifficulty === "string" && entry.botDifficulty ? normalizeBotDifficulty(entry.botDifficulty) : "",
        daily: normalizeDailyChallengeMeta(entry.daily),
        tutorial: entry.tutorial === true,
        // The local runtime attaches the finished match's replay record here; the finish
        // recorder (maybeRecordLocalSoloResult) reads it to offer "리플레이 저장" and
        // "경기 분석 보기". It was missing from this whitelist since the replay feature shipped,
        // so both post-game buttons never appeared in real play. validateReplayRecord() still
        // vets it before use.
        replay: entry.replay && typeof entry.replay === "object" ? entry.replay : null,
      };
    })
    .filter(Boolean);
}

function normalizeMaxMatchHistory(rawMaxMatchHistory) {
  const parsed = Number(rawMaxMatchHistory);
  if (!Number.isFinite(parsed)) {
    return DEFAULT_MAX_MATCH_HISTORY;
  }
  const normalized = Math.max(1, Math.trunc(parsed));
  return Math.min(normalized, 200);
}

function getHistoryStreak(history) {
  const firstWinner = history[0]?.winner;
  if (!firstWinner) return { winner: null, count: 0 };
  let count = 0;
  for (const record of history) {
    if (record.winner !== firstWinner) break;
    count += 1;
  }
  return { winner: firstWinner, count };
}

function buildHistoryStat(label, value, className = "") {
  const stat = document.createElement("span");
  stat.className = `history-stat ${className}`.trim();
  const labelEl = document.createElement("span");
  labelEl.textContent = label;
  const valueEl = document.createElement("strong");
  valueEl.textContent = value;
  stat.append(labelEl, valueEl);
  return stat;
}

function buildHistoryMeta(text, className = "") {
  const meta = document.createElement("span");
  meta.className = `history-meta-chip ${className}`.trim();
  meta.textContent = text;
  return meta;
}

function buildEmptyState(tagName, className, icon, title, body, action = null) {
  const empty = document.createElement(tagName);
  empty.className = `empty-state ${className}`.trim();
  const mark = document.createElement("span");
  mark.className = "empty-state-mark";
  mark.textContent = icon;
  const copy = document.createElement("span");
  copy.className = "empty-state-copy";
  const heading = document.createElement("strong");
  heading.className = "empty-state-title";
  heading.textContent = title;
  const detail = document.createElement("span");
  detail.className = "empty-state-body";
  detail.textContent = body;
  copy.append(heading, detail);
  const actions = Array.isArray(action) ? action : action ? [action] : [];
  const visibleActions = actions.filter((entry) => entry && typeof entry.label === "string");
  if (visibleActions.length > 0) {
    const actionGroup = document.createElement("div");
    actionGroup.className = "empty-state-actions";
    for (const currentAction of visibleActions) {
      const actionButton = document.createElement("button");
      actionButton.type = "button";
      actionButton.className = currentAction.className || "ghost-button empty-state-action";
      actionButton.textContent = currentAction.label;
      actionButton.disabled = Boolean(currentAction.disabled);
      if (currentAction.title) {
        actionButton.title = currentAction.title;
      }
      if (typeof currentAction.onAction === "function") {
        actionButton.addEventListener("click", () => {
          if (actionButton.disabled) {
            return;
          }
          try {
            void Promise.resolve(currentAction.onAction(actionButton));
          } catch {
            setFlashMessage(t("common.actionFailed"));
            render();
          }
        });
      }
      actionGroup.append(actionButton);
    }
    copy.append(actionGroup);
  }
  empty.append(mark, copy);
  return empty;
}

function renderHistory() {
  refs.historyList.replaceChildren();
  const total = clientState.matchHistory.length;
  const visibleHistory = clientState.matchHistory.slice(0, HISTORY_RENDER_LIMIT);
  const visibleCount = visibleHistory.length;
  const maxMatchHistory = clientState.maxMatchHistory || DEFAULT_MAX_MATCH_HISTORY;
  const rubyWins = clientState.matchHistory.filter((record) => record.winner === "A").length;
  const cobaltWins = clientState.matchHistory.filter((record) => record.winner === "B").length;
  const rubyRate = total ? Math.round((rubyWins / total) * 100) : 0;
  const cobaltRate = total ? Math.round((cobaltWins / total) * 100) : 0;
  const keepPolicyLabel = isSoloContext()
    ? t("history.policy.solo", { n: maxMatchHistory })
    : t("history.policy.room", { n: maxMatchHistory })

  if (refs.historyPolicy) {
    refs.historyPolicy.textContent = keepPolicyLabel;
  }

  refs.historySummary.replaceChildren();

  if (clientState.matchHistory.length === 0) {
    const soloHintContext = isSoloContext();
    const historyAction = soloHintContext
      ? {
          label: t("history.empty.action"),
          title: t("history.empty.actionTitle"),
          onAction: () => startOfflineSolo(),
        }
      : clientState.roomCode
        ? {
            label: t("history.empty.rulesAction"),
            title: t("history.empty.rulesActionTitle"),
            onAction: () => openHelpModal(),
          }
        : {
            label: t("history.empty.joinAction"),
            title: t("history.empty.joinActionTitle"),
            onAction: () => {
              focusGatewayPrimaryInput();
            },
          };
    refs.historySummary.append(
      buildHistoryStat(t("history.stat.recent"), formatGameCount(0)),
      buildHistoryStat(t("history.stat.winRate"), t("status.waiting")),
      buildHistoryStat(t("history.stat.flow"), t("history.value.beforeFirst"))
    );
    refs.historySummary.setAttribute("aria-label", t("history.summary.emptyAria"));
    refs.historyList.appendChild(
      buildEmptyState(
        "li",
        "history-empty",
        "★",
        t("history.empty.title"),
        t("history.empty.body"),
        historyAction
      )
    );
    return;
  }

  const streak = getHistoryStreak(clientState.matchHistory);
  const streakLabel =
    streak.count >= 2 && streak.winner
      ? t("history.streak", { team: TEAM_LABELS[streak.winner] || t("history.winningTeam"), count: streak.count })
      : t("history.value.close");
  refs.historySummary.append(
    buildHistoryStat(t("history.stat.recent"), formatGameCount(total)),
    buildHistoryStat(t("history.stat.ruby"), `${rubyRate}%`, "ruby"),
    buildHistoryStat(t("history.stat.cobalt"), `${cobaltRate}%`, "cobalt"),
    buildHistoryStat(t("history.stat.flow"), streakLabel, streak.winner === "A" ? "ruby" : streak.winner === "B" ? "cobalt" : "")
  );
  refs.historySummary.setAttribute(
    "aria-label",
    t("history.summary.aria", { total, ruby: rubyRate, cobalt: cobaltRate, streak: streakLabel })
  );

  for (const [index, record] of visibleHistory.entries()) {
    const item = document.createElement("li");
    item.className = `history-item ${record.winner === "A" ? "ruby" : "cobalt"}${index === 0 ? " latest" : ""}`;

    const head = document.createElement("div");
    head.className = "history-item-head";
    const headline = document.createElement("strong");
    headline.textContent = t("victory.winner", {
      team: TEAM_LABELS[record.winner] || engineText(record.winnerName) || t("history.winningTeam"),
    });
    const score = document.createElement("span");
    score.className = "history-score";
    score.textContent = `${record.scores?.A ?? 0} : ${record.scores?.B ?? 0}`;
    head.append(headline, score);

    const meta = document.createElement("div");
    meta.className = "history-item-meta";
    const mode =
      record.testMode === "solo"
        ? t("history.soloTest", { mode: botModeLabel(record.botDifficulty) })
        : record.testMode === "local-solo"
          ? t("history.offlineSolo", { mode: botModeLabel(record.botDifficulty) })
          : t("history.multiplayer");
    meta.append(
      buildHistoryMeta(index === 0 ? t("history.meta.latest") : `#${record.matchNumber}`, index === 0 ? "latest" : ""),
      buildHistoryMeta(formatHistoryTime(record.finishedAt)),
      buildHistoryMeta(mode)
    );
    if (record.daily) {
      meta.appendChild(buildHistoryMeta(t("history.meta.daily", { n: record.daily.number }), "daily"));
    }
    if (record.tutorial) {
      meta.appendChild(buildHistoryMeta(t("history.meta.tutorial")));
    }
    const duration = formatMatchDuration(record.durationMs);
    if (duration) {
      meta.appendChild(buildHistoryMeta(duration, "duration"));
    }

    item.append(head, meta);
    refs.historyList.appendChild(item);
  }

  if (total > HISTORY_RENDER_LIMIT) {
    const trimNotice = document.createElement("li");
    trimNotice.className = "history-trim-notice";
    trimNotice.textContent = t("history.trimNotice", { total, shown: Math.min(total, visibleCount), max: maxMatchHistory });
    refs.historyList.appendChild(trimNotice);
  }
}

function renderSpectators() {
  refs.spectatorList.replaceChildren();
  refs.spectatorSummary.textContent =
    clientState.spectatorCount > 0
      ? t("spectators.summary.count", {
          n: clientState.spectatorCount,
          state: clientState.allowSpectators ? t("spectators.summary.entryOpen") : t("spectators.summary.entryClosed"),
        })
      : clientState.allowSpectators
        ? t("spectators.summary.none")
        : t("spectators.empty.closed");

  if (clientState.spectators.length === 0) {
    const spectatorCount = occupiedSeatCount();
    const canCopySpectatorInvite = Boolean(clientState.roomCode && !clientState.localMode);
    const spectatorAction =
      !clientState.allowSpectators || !canCopySpectatorInvite
        ? {
            label: isHost() ? t("spectators.empty.open") : t("spectators.empty.closed"),
            disabled: !isHost() || !canCopySpectatorInvite,
            title: isHost()
              ? t("spectators.empty.openTitle")
              : t("spectators.empty.hostOnly"),
            onAction: async () => {
              if (!isHost()) {
                setFlashMessage(t("spectators.empty.hostOnly"));
                return;
              }
              setRoomSettings({ allowSpectators: true });
            },
          }
        : {
            label: t("spectators.empty.copyLink"),
            title: t("spectators.empty.copyLinkTitle", { code: clientState.roomCode }),
            disabled: !clientState.roomCode || clientState.localMode || !clientState.allowSpectators,
            onAction: async () => {
              await copySpectatorLink();
            },
          };
    refs.spectatorList.appendChild(
      clientState.allowSpectators
        ? buildEmptyState(
            "div",
            "spectator-empty",
            "◎",
            t("spectators.empty.noneTitle"),
            spectatorCount >= (displayRequiredPlayerCount() || 6)
              ? t("spectators.empty.shareBody")
              : t("spectators.empty.waitBody"),
            spectatorAction
          )
        : buildEmptyState(
            "div",
            "spectator-empty",
            "×",
            t("spectators.empty.closed"),
            t("spectators.empty.closedBody"),
            spectatorAction
          )
    );
    return;
  }

  for (const spectator of clientState.spectators) {
    const item = document.createElement("article");
    item.className = `spectator-item ${spectator.connected ? "online" : "offline"}`;

    const name = document.createElement("strong");
    name.textContent = spectator.name || t("spectators.unnamed");

    const meta = document.createElement("span");
    meta.className = "spectator-meta";
    meta.textContent = t("spectators.meta", {
      status: spectator.connected ? t("seat.online") : t("seat.offline"),
      time: formatHistoryTime(spectator.joinedAt),
    });

    item.append(name, meta);
    refs.spectatorList.appendChild(item);
  }
}

function renderChat() {
  if (!refs.chatLog) return;
  refs.chatLog.replaceChildren();
  if (!clientState.chatMessages.length) {
    const hasGateway = Boolean(refs.createName || refs.joinName);
    const chatOfflineContext = isSoloContext();
    const chatAction = clientState.roomCode && !clientState.localMode
      ? {
          label: t("chat.empty.writeFirst"),
          title: t("chat.empty.writeFirstTitle"),
          onAction: () => {
            if (!refs.chatInput) return;
            refs.chatInput.focus();
            refs.chatInput.value = "";
          },
        }
      : {
          label: chatOfflineContext ? t("chat.empty.soloAction") : t("chat.empty.joinAction"),
          disabled: chatOfflineContext || !hasGateway,
          title: chatOfflineContext
            ? t("chat.empty.soloActionTitle")
            : t("chat.empty.joinActionTitle"),
          onAction: () => {
            if (chatOfflineContext || !hasGateway) {
              return;
            }
            focusGatewayPrimaryInput();
          },
        };
    refs.chatLog.appendChild(
      buildEmptyState(
        "div",
        "chat-empty",
        "!",
        t("chat.empty.title"),
        t("chat.empty.body"),
        chatAction
      )
    );
    return;
  }
  for (const entry of clientState.chatMessages) {
    const item = document.createElement("p");
    item.className = "chat-line";
    const author = document.createElement("strong");
    author.textContent = `${entry.author || t("chat.anonymous")}:`;
    const text = document.createElement("span");
    text.textContent = entry.text || "";
    item.append(author, text);
    refs.chatLog.appendChild(item);
  }
  refs.chatLog.scrollTop = refs.chatLog.scrollHeight;
  syncChatUnread();
}

// Unread dot on the chat drawer trigger (only visible where chat lives in a drawer).
function syncChatUnread() {
  const count = clientState.chatMessages.length;
  // The panels are on screen either in the drawer or, on tall desktop windows, in the HUD
  // column (then the drawer trigger itself is display:none).
  const panelsVisible =
    gameChrome.drawerOpen || (refs.gamePanelsBtn != null && getComputedStyle(refs.gamePanelsBtn).display === "none");
  const seeing = !isGameChromeActive() || (panelsVisible && gameChrome.tab === "chat");
  if (seeing || count <= gameChrome.seenChat) {
    gameChrome.seenChat = Math.max(gameChrome.seenChat, seeing ? count : gameChrome.seenChat);
    if (seeing) refs.gamePanelsBtn?.removeAttribute("data-unread");
    return;
  }
  refs.gamePanelsBtn?.setAttribute("data-unread", "true");
}

function getChatSendCooldownMs() {
  return Math.max(0, clientState.chatCooldownUntil - Date.now());
}

function normalizeChatText(rawText) {
  return String(rawText || "").slice(0, CHAT_MAX_LENGTH).trim().replace(/\s+/g, " ");
}

function setChatFeedback(message, status = "info") {
  if (!refs.chatFeedback) return;
  const safe = typeof message === "string" ? message : "";
  const text = safe.trim();
  if (!text) {
    refs.chatFeedback.textContent = "";
    refs.chatFeedback.dataset.status = "hidden";
    return;
  }
  if (clientState.chatFeedbackTimer) {
    window.clearTimeout(clientState.chatFeedbackTimer);
    clientState.chatFeedbackTimer = null;
  }
  refs.chatFeedback.textContent = text;
  refs.chatFeedback.dataset.status = status;
  clientState.chatFeedbackTimer = window.setTimeout(() => {
    if (!refs.chatFeedback) return;
    refs.chatFeedback.textContent = "";
    refs.chatFeedback.dataset.status = "hidden";
    clientState.chatFeedbackTimer = null;
  }, CHAT_FEEDBACK_MS);
}

function updateChatUi() {
  if (!refs.chatInput || !refs.chatSendBtn || !refs.chatCharCount) return;
  const text = refs.chatInput.value || "";
  const length = text.length;
  const cooldownMs = getChatSendCooldownMs();
  const hasRoom = Boolean(clientState.roomCode && !clientState.localMode);
  const hasText = text.trim().length > 0;
  refs.chatCharCount.textContent = `${length} / ${CHAT_MAX_LENGTH}`;
  refs.chatSendBtn.disabled = !hasRoom || !hasText || cooldownMs > 0;
  if (!hasRoom) {
    setChatFeedback(t("chat.feedback.soloOnly"), "info");
  } else if (hasText) {
    setChatFeedback("", "hidden");
  }
  refs.chatCharCount.setAttribute(
    "data-status",
    cooldownMs > 0 ? `cooldown-${Math.max(1, Math.ceil(cooldownMs / 100))}` : "ready"
  );
  if (clientState.chatCooldownTimer) {
    window.clearTimeout(clientState.chatCooldownTimer);
    clientState.chatCooldownTimer = null;
  }
  if (cooldownMs > 0) {
    const timerId = window.setTimeout(() => {
      clientState.chatCooldownTimer = null;
      updateChatUi();
    }, 100);
    clientState.chatCooldownTimer = timerId;
  }
}

function renderPileActions() {
  const topCard = clientState.game?.discardTopCard;
  refs.discardTopCard.textContent = topCard ? topCard.label : t("status.empty");
  refs.discardPileBtn.classList.toggle("has-card", Boolean(topCard));
  refs.discardPileBtn.classList.toggle("red-card", Boolean(topCard?.isRed));
  refs.discardPileBtn.classList.toggle("black-card", Boolean(topCard && !topCard.isRed));
  refs.discardPileBtn.dataset.cardRank = topCard?.rank || "";
  refs.discardPileBtn.dataset.cardSuit = topCard?.suit || "";
  refs.discardPileBtn.dataset.cardLabel = topCard?.label || "";
  refs.deckPileBtn.dataset.deckCount = String(clientState.game?.deckCount ?? 0);
  refs.discardPileBtn.disabled = !canUseDiscardPile();
  refs.deckPileBtn.disabled = !canUseDeckPile();
  refs.discardPileBtn.classList.toggle("active", canUseDiscardPile());
  refs.deckPileBtn.classList.toggle("active", canUseDeckPile());
  refs.discardPileBtn.setAttribute("aria-pressed", String(canUseDiscardPile()));
  refs.deckPileBtn.setAttribute("aria-pressed", String(canUseDeckPile()));
}

function renderStatus() {
  const offlineOnlyRuntime = isOfflineOnlyRuntime();
  document.body.dataset.phase = clientState.roomPhase;
  document.body.dataset.game = clientState.game?.phase || "none";
  document.body.dataset.hasRoom = clientState.roomCode ? "true" : "false";
  document.body.dataset.solo = clientState.localMode ? "true" : "false";
  document.body.dataset.staticHost = offlineOnlyRuntime ? "true" : "false";
  document.body.dataset.turn = isYourTurn() ? "yours" : "waiting";
  document.body.dataset.team = yourPlayer()?.team || "";
  document.body.dataset.role = clientState.yourRole || "none";
  document.body.dataset.selected = clientState.selectedCardId ? "true" : "false";
  document.body.dataset.ai = clientState.botThinkingSeatIndex == null ? "idle" : "thinking";
  document.body.dataset.winner = clientState.game?.winner || "";
  document.body.dataset.botMode = clientState.botDifficulty || "smart";
  document.body.dataset.spectatorsAllowed = clientState.allowSpectators ? "true" : "false";
  document.body.dataset.rematchMode = clientState.rematchMode || "all";
  document.body.dataset.pendingStep = clientState.pendingStep?.type || "none";
  const isReconnecting = Boolean(
    !clientState.localMode &&
      !offlineOnlyRuntime &&
      !clientState.socketReady &&
      !clientState.reconnectPaused &&
      !clientState.sessionTakenOver
  );
  refs.connectionIndicator.textContent = clientState.localMode
    ? t("conn.offlineSolo")
      : offlineOnlyRuntime
        ? t("conn.staticBuild")
        : clientState.socketReady
          ? t("conn.live")
          : clientState.reconnectPaused
            ? t("conn.paused")
            : isReconnecting
              ? t("conn.recovering", {
                attempts: clientState.reconnectAttempts
                  ? t("conn.recoveringAttempts", { count: clientState.reconnectAttempts })
                  : "",
                delay: clientState.reconnectDelayMs > 0
                  ? t("conn.recoveringDelay", { delay: formatRetryDelay(clientState.reconnectDelayMs) })
                  : "",
              })
              : t("conn.waiting");
  refs.currentOrigin.textContent = window.location.origin;
  if (refs.homeFriendsStatus) {
    refs.homeFriendsStatus.textContent = refs.connectionIndicator.textContent;
    refs.homeFriendsStatus.dataset.live = String(Boolean(clientState.socketReady && !clientState.localMode));
  }
  if (refs.gatewaySubtitle) {
    refs.gatewaySubtitle.textContent = offlineOnlyRuntime
      ? t("gateway.subtitle.static")
      : t("gateway.subtitle");
  }
  if (refs.createRoomBtn) {
    if (offlineOnlyRuntime) {
      refs.createRoomBtn.disabled = true;
      refs.createRoomBtn.dataset.staticDisabled = "true";
    } else if (refs.createRoomBtn.dataset.staticDisabled === "true") {
      refs.createRoomBtn.disabled = false;
      delete refs.createRoomBtn.dataset.staticDisabled;
    }
    refs.createRoomBtn.textContent = offlineOnlyRuntime ? t("gateway.needServer") : t("gateway.createRoom");
    refs.createRoomBtn.title = offlineOnlyRuntime ? t("gateway.createRoom.staticTitle") : t("gateway.createRoom.title");
  }
  refreshCreateFormState();
  if (refs.joinRoomBtn) {
    if (offlineOnlyRuntime) {
      refs.joinRoomBtn.disabled = true;
      refs.joinRoomBtn.dataset.staticDisabled = "true";
    } else if (refs.joinRoomBtn.dataset.staticDisabled === "true") {
      refs.joinRoomBtn.disabled = false;
      delete refs.joinRoomBtn.dataset.staticDisabled;
    }
    refs.joinRoomBtn.textContent = offlineOnlyRuntime ? t("gateway.needServer") : t("gateway.joinRoom");
    refs.joinRoomBtn.title = offlineOnlyRuntime ? t("gateway.joinRoom.staticTitle") : t("gateway.joinRoom.title");
  }
  if (refs.joinAsSpectator) {
    refs.joinAsSpectator.disabled = offlineOnlyRuntime;
    refs.joinAsSpectator.title = offlineOnlyRuntime
      ? t("gateway.spectatorJoin.staticTitle")
      : "";
  }
  if (refs.joinCode) {
    if (offlineOnlyRuntime) {
      refs.joinCode.disabled = true;
      refs.joinCode.dataset.staticDisabled = "true";
    } else if (refs.joinCode.dataset.staticDisabled === "true") {
      refs.joinCode.disabled = false;
      delete refs.joinCode.dataset.staticDisabled;
    }
  }
  refreshJoinFormState();
  renderQuickMatch();
  if (typeof updateWelcomeModePanel === "function") {
    updateWelcomeModePanel();
  }
  const inviteUrl = clientState.roomCode ? buildInviteUrl(clientState.roomCode, getInviteRole()) : "";
  refs.activeRoomCode.textContent = clientState.roomCode || t("share.notConnected");
  if (clientState.localMode) {
    refs.roomLinkPreview.textContent = t("share.preview.solo");
  } else if (clientState.roomCode) {
    refs.roomLinkPreview.textContent = inviteUrl;
  } else {
    refs.roomLinkPreview.textContent = t("share.preview.empty");
  }
  const canShareRoom = Boolean(clientState.roomCode && !clientState.localMode);
  const canCopyRoomCode = canShareRoom;
  refs.activeRoomCode.disabled = !canCopyRoomCode;
  refs.activeRoomCode.classList.toggle("copyable", canCopyRoomCode);
  refs.activeRoomCode.setAttribute("aria-label", canCopyRoomCode ? t("share.code.copyAria", { code: clientState.roomCode }) : t("share.code.none"));
  refs.activeRoomCode.title = canCopyRoomCode ? t("share.code.copyTitle") : t("share.code.noneTitle");
  refs.roomLinkPreview.disabled = !canShareRoom;
  refs.roomLinkPreview.classList.toggle("copyable", canShareRoom);
  refs.roomLinkPreview.setAttribute("aria-label", canShareRoom ? t("share.link.copyAria") : t("share.link.none"));
  refs.roomLinkPreview.title = canShareRoom ? t("share.link.copyTitle") : t("share.link.noneTitle");
  refs.roomLinkPreview.setAttribute("aria-describedby", canShareRoom ? "room-link-preview-desc" : "");
  if (refs.roomLinkHint) {
  refs.roomLinkHint.hidden = !canShareRoom;
  }
  const roleAwareInviteUrl = canShareRoom ? buildInviteUrl(clientState.roomCode, getInviteRole()) : window.location.origin;
  refs.openRoomLink.href = roleAwareInviteUrl;
  refs.openRoomLink.tabIndex = canShareRoom ? 0 : -1;
  refs.openRoomLink.setAttribute("aria-disabled", canShareRoom ? "false" : "true");
  refs.openRoomLink.setAttribute(
    "aria-label",
    canShareRoom ? t("share.open.aria", { code: clientState.roomCode }) : t("share.open.none")
  );
  refs.openRoomLink.title = canShareRoom ? t("share.open.title") : t("share.open.noneTitle");
  refs.copyCodeBtn.disabled = !canShareRoom;
  refs.copyRoomBtn.disabled = !canShareRoom;
  refs.copySpectatorLinkBtn.disabled = !canShareRoom || !clientState.allowSpectators;
  refs.shareRoomBtn.disabled = !canShareRoom;
  refs.openRoomLink.classList.toggle("disabled", !canShareRoom);
  if (clientState.localMode) {
    refs.leaveRoomBtn.disabled = false;
    refs.leaveRoomBtn.hidden = false;
    refs.leaveRoomBtn.textContent = t("solo.exit");
    refs.leaveRoomBtn.title = t("solo.exitTitle");
  } else {
    refs.leaveRoomBtn.disabled = !canLeaveRoom();
    refs.leaveRoomBtn.hidden = !clientState.roomCode;
    refs.leaveRoomBtn.textContent = t("share.leaveRoom");
    refs.leaveRoomBtn.title = canLeaveRoom()
      ? t("share.leave.title")
      : clientState.roomPhase === "playing"
        ? t("share.leave.playingTitle")
        : t("share.leave.noRoomTitle");
  }
  refs.startTestBtn.disabled = !(clientState.roomCode && clientState.roomPhase === "lobby" && isHost());
  updateInstallButton();
  updateNotificationButton();
  updateCreateTeamSizeButtons();
  updateAiModeButtons();
  updateHostSettingsControls();

  renderSeatCards();
  renderHand();
  renderSpectators();
  renderChat();
  updateChatUi();
  renderPileActions();

  const requiredPlayers = displayRequiredPlayerCount();
  const filledSeats = clientState.roomCode ? occupiedSeatCount() : 0;
  const remainingSeats = Math.max(0, requiredPlayers - filledSeats);
  const progressPercent = requiredPlayers > 0 ? Math.min(100, (filledSeats / requiredPlayers) * 100) : 0;
  const teamSize = displayTeamSize();
  const matchLabel = TEAM_SIZE_LABELS[teamSize] || TEAM_SIZE_LABELS[3];
  refs.rubySeatLegend.textContent = t("topbar.legend.ruby", { seats: seatIndexesForTeam("A", requiredPlayers).join(" · ") });
  refs.cobaltSeatLegend.textContent = t("topbar.legend.cobalt", { seats: seatIndexesForTeam("B", requiredPlayers).join(" · ") });
  refs.occupancyText.textContent = `${filledSeats} / ${requiredPlayers}`;
  refs.occupancyFill.style.width = `${progressPercent}%`;
  refs.inviteProgressCard.hidden = !clientState.roomCode || clientState.localMode;
  refs.inviteProgressCount.textContent = `${filledSeats} / ${requiredPlayers}`;
  refs.inviteProgressFill.style.width = `${progressPercent}%`;
  refs.inviteProgressHint.textContent =
    clientState.roomCode && remainingSeats > 0
      ? t("lobby.invite.remaining", { match: matchLabel, n: remainingSeats })
      : clientState.roomCode
        ? clientState.game
          ? t("lobby.invite.inGame")
          : t("lobby.invite.full")
        : t("lobby.invite.empty");
  refs.lobbyProgressCard.hidden = !clientState.roomCode || Boolean(clientState.game);
  refs.lobbyProgressCount.textContent = `${filledSeats} / ${requiredPlayers}`;
  refs.lobbyProgressFill.style.width = `${progressPercent}%`;
  refs.lobbyProgressHint.textContent =
    remainingSeats > 0 ? t("lobby.progress.remaining", { match: matchLabel, n: remainingSeats }) : t("lobby.progress.full");
  refs.roomSubtitle.textContent = clientState.localMode
    ? t("room.subtitle.solo")
    : clientState.roomCode
    ? t("room.subtitle.room", {
        code: clientState.roomCode,
        match: matchLabel,
        filled: filledSeats,
        required: requiredPlayers,
        spectators: clientState.spectatorCount,
        spectatorState: clientState.allowSpectators ? t("room.spectatorsOpen") : t("room.spectatorsClosed"),
      })
    : t("room.subtitle");
  refs.roomHint.textContent = clientState.localMode
    ? t("room.hint.solo")
    : clientState.roomCode
    ? clientState.yourRole === "spectator"
      ? t("room.hint.spectator", { n: clientState.spectatorCount })
      : clientState.roomPhase === "lobby" && isHost()
      ? t("room.hint.host", { match: matchLabel })
      : t("room.hint.waiting", { n: requiredPlayers })
    : t("room.hint.none");
  refs.spectatorCount.textContent = t("status.peopleCount", { n: clientState.spectatorCount });

  const selectedCardHint =
    clientState.selectedCardId && clientState.legalTargets.length > 0
      ? t("hand.selectionHint.targets", { n: clientState.legalTargets.length })
      : "";

  if (!clientState.game) {
    refs.victoryCard.hidden = true;
    refs.rematchBtn.disabled = true;
    refs.rematchVoteStatus.textContent = t("rematch.voteStatus", { votes: 0, required: 0 });
    refs.turnSubtitle.textContent = clientState.localMode
      ? t("turn.soloWaiting")
      : clientState.roomCode
        ? t("turn.lobbyWaiting", { match: matchLabel })
        : t("turn.notInRoom");
    refs.turnPlayer.textContent = clientState.localMode ? t("turn.solo") : clientState.roomCode ? t("turn.playerWaiting") : t("turn.waiting");
    if (refs.turnTeamName) {
      refs.turnTeamName.textContent = "-";
    } else {
      refs.turnTeam.textContent = "-";
    }
    refs.turnTeam.className = "";
    const lobbyThinkingDots = refs.turnTeam.querySelector(".thinking-dots");
    if (lobbyThinkingDots) {
      lobbyThinkingDots.remove();
    }
    if (refs.turnThinkingTimer) {
      refs.turnThinkingTimer.hidden = true;
      refs.turnThinkingTimer.textContent = "";
    }
    const lobbyReadyText =
      remainingSeats > 0
        ? t("lobby.ready.remaining", { n: remainingSeats })
        : t("lobby.invite.full");
    refs.statusMessage.textContent = clientState.localMode
      ? t("status.pregame.solo")
      : clientState.roomCode
          ? clientState.yourRole === "spectator"
            ? t("status.pregame.spectator")
            : isHost()
          ? t("status.pregame.host", { filled: filledSeats, required: requiredPlayers, ready: lobbyReadyText })
          : t("status.pregame.joined", { filled: filledSeats, required: requiredPlayers, ready: lobbyReadyText })
        : t("gateway.initialPrompt");
    refs.scoreRuby.textContent = t("status.sequences", { n: 0, required: 2 });
    refs.scoreCobalt.textContent = t("status.sequences", { n: 0, required: 2 });
    refs.deckCount.textContent = t("status.cardCount", { n: 0 });
    refs.discardCount.textContent = t("status.cardCount", { n: 0 });
    refs.handCaption.textContent = t("hand.captionPregame");
    refs.selectionHint.textContent = selectedCardHint
      ? selectedCardHint
      : clientState.localMode
      ? t("hand.selectionHint.pregameSolo")
      : t("hand.selectionHint.pregameMulti");
    refs.cancelSelectionBtn.disabled = true;
    refs.discardDeadBtn.disabled = true;
    refs.logList.replaceChildren();
    const soloHintContext = isSoloContext();
    const pregameAction = soloHintContext
      ? {
          label: t("log.empty.soloAction"),
          title: t("log.empty.soloActionTitle"),
          onAction: () => {
            if (refs.startTestBtn) {
              refs.startTestBtn.focus();
              refs.startTestBtn.click();
            }
          },
        }
      : {
          label: clientState.roomCode ? t("log.empty.toRoom") : t("log.empty.join"),
          title: clientState.roomCode ? t("log.empty.toRoomTitle") : t("log.empty.joinTitle"),
          onAction: () => {
            if (clientState.roomCode) {
              document.getElementById("game-canvas")?.scrollIntoView({ behavior: "smooth", block: "center" });
            } else {
              focusGatewayPrimaryInput();
            }
          },
        };
    const reconnectHint = !clientState.localMode && !isOfflineOnlyRuntime() && !clientState.socketReady;
    const pregameActions = Array.isArray(pregameAction) ? pregameAction : [pregameAction];
    if (reconnectHint) {
      pregameActions.push({
        label: t("log.empty.reconnect"),
        title: t("log.empty.reconnectTitle"),
        onAction: () => {
          forceReconnectNow();
        },
      });
    }
    refs.logList.appendChild(
      buildEmptyState(
        "li",
        "log-empty",
        "•",
        t("log.empty.title"),
        t("log.empty.pregameBody"),
        pregameActions
      )
    );
    renderHistory();
    // Leaving a game (solo → home) must also leave the locked game shell.
    syncGameChrome();
    return;
  }

  const player = currentPlayer();
  const isBotThinking = clientState.botThinkingSeatIndex != null;
  const winnerMeta = clientState.game.winner ? TEAM_META[clientState.game.winner] : null;
  const pendingStep = clientState.pendingStep;
  const thinkingSeat =
    clientState.game?.seats?.find((seat) => seat.seatIndex === clientState.botThinkingSeatIndex) || null;

  if (isBotThinking) {
    syncBotThinkingTimer(clientState.botThinkingSeatIndex);
  } else {
    clearBotThinkingTimer();
  }

  refs.turnSubtitle.textContent =
    clientState.game.phase === "finished"
      ? t("turn.finished")
      : pendingStep?.type === "discard"
        ? t("turn.discard")
      : pendingStep?.type === "draw"
        ? t("turn.draw")
      : isBotThinking
        ? t("turn.aiThinking")
      : t("turn.seatTurn", { seat: player?.seatIndex + 1 || "-" });
  // A closed tab used to look like a slow player: the banner kept the name with no hint, and
  // the game just waited. Mark a disconnected human whose turn it is.
  const currentSeatInfo = clientState.seats?.find((seat) => seat.seatIndex === player?.seatIndex);
  const currentSeatOffline = Boolean(player && currentSeatInfo && !currentSeatInfo.isBot && currentSeatInfo.connected === false);
  refs.turnPlayer.textContent = currentSeatOffline
    ? t("turn.playerOffline", { name: displayName(player?.name) || t("turn.unknownPlayer") })
    : displayName(player?.name) || t("turn.unknownPlayer");
  const turnTeamLabel = player ? TEAM_LABELS[player.team] || TEAM_META[player.team].name : "-";
  refs.turnTeam.className = player?.team === "A" ? "team-ruby" : player?.team === "B" ? "team-cobalt" : "";
  if (refs.turnTeamName) {
    refs.turnTeamName.textContent = turnTeamLabel;
  } else {
    refs.turnTeam.textContent = turnTeamLabel;
  }
  if (isBotThinking) {
    refs.turnTeam.classList.add("turn-thinking");
    const dots = document.createElement("span");
    dots.className = "thinking-dots";
    dots.setAttribute("aria-hidden", "true");
    dots.append(document.createElement("i"), document.createElement("i"), document.createElement("i"));
    refs.turnTeam.appendChild(dots);
  } else {
    const thinkingDots = refs.turnTeam.querySelector(".thinking-dots");
    if (thinkingDots) {
      thinkingDots.remove();
    }
  }

  refs.victoryCard.hidden = !winnerMeta;
  const dailyMeta = winnerMeta && clientState.localMode ? clientState.dailyChallenge : null;
  const dailyEntry = dailyMeta ? dailyResultsCache[dailyMeta.dateKey] : null;
  if (refs.victoryDailyResult) {
    refs.victoryDailyResult.hidden = !dailyEntry;
    if (dailyEntry) {
      const streak = computeDailyStreak(dailyResultsCache, dailyMeta.dateKey);
      const durationLabel = formatMatchDuration(dailyEntry.durationMs);
      refs.victoryDailyResult.textContent = [
        t("daily.result.headline", { n: dailyMeta.number, result: dailyEntry.won ? t("daily.result.won") : t("daily.result.lost") }),
        durationLabel || null,
        dailyEntry.won && streak.current > 1 ? t("daily.result.streak", { n: streak.current }) : null,
        dailyEntry.attempts > 1 ? t("daily.result.attempt", { n: dailyEntry.attempts }) : null,
      ]
        .filter(Boolean)
        .join(" · ");
    }
  }
  if (refs.shareDailyBtn) {
    refs.shareDailyBtn.hidden = !dailyEntry;
  }
  if (refs.saveReplayBtn) {
    // A replay is offered only for a finished local game whose reproducible record was
    // captured. Networked games have no replay (client lacks full state).
    refs.saveReplayBtn.hidden = !(winnerMeta && clientState.localMode && pendingReplayToSave && !pendingReplaySaved);
  }
  if (refs.viewAnalysisBtn) {
    // The offline analysis is offered for the same finished local games that carry a replay —
    // it opens the replay modal preloaded with the just-finished game + its moments/eval bar.
    refs.viewAnalysisBtn.hidden = !(winnerMeta && clientState.localMode && pendingReplayToSave);
  }
  if (refs.shareModeBtn) {
    // The mode-result share is offered only for a finished solo-mode game (puzzle/gauntlet/
    // survival/time-attack) that staged share text on finish.
    refs.shareModeBtn.hidden = !(winnerMeta && clientState.localMode && pendingModeShare);
  }
  if (winnerMeta) {
    const voteCount = clientState.rematchVoteSeatIndexes.length;
    const requiredVotes = clientState.rematchRequiredVotes || 0;
    const alreadyVoted = hasVotedForRematch();
    refs.victoryWinner.textContent = t("victory.winner", { team: TEAM_LABELS[clientState.game.winner] || winnerMeta.name });
    refs.victoryScore.textContent = t("victory.score", { a: clientState.game.scores.A, b: clientState.game.scores.B });
  if (clientState.rematchMode === "host") {
      // Local solo snapshots carry no isHost flag, so isHost() is always false
      // there — the single human player is the host by construction. Without this branch
      // the rematch button stayed permanently disabled after every offline solo game.
      const localSolo = clientState.localMode;
      const dailyRun = localSolo && Boolean(clientState.dailyChallenge);
      refs.rematchVoteStatus.textContent = localSolo
        ? dailyRun
          ? t("rematch.recordsFirstGame")
          : t("rematch.canRestart")
        : isHost()
          ? t("rematch.hostCanStart")
          : t("rematch.hostWaiting");
      refs.rematchBtn.disabled = clientState.roomPhase !== "finished" || (!localSolo && !isHost());
      refs.rematchBtn.textContent = localSolo ? (dailyRun ? t("rematch.retryPuzzle") : t("rematch.start")) : isHost() ? t("rematch.start") : t("rematch.hostWait");
      refs.rematchBtn.setAttribute(
        "aria-label",
        localSolo ? t("rematch.retryPuzzleAria", { label: refs.rematchBtn.textContent }) : isHost() ? t("rematch.hostOnlyAria") : t("rematch.hostWaitAria")
      );
    } else {
      refs.rematchVoteStatus.textContent = t("rematch.voteStatus", { votes: voteCount, required: requiredVotes });
      // Toggle UX: a player who already voted can click again to retract, so we keep the
      // button enabled and re-label it. Spectators and pre-finish phase stay disabled.
      refs.rematchBtn.disabled = clientState.roomPhase !== "finished" || clientState.yourRole !== "player";
      refs.rematchBtn.textContent = alreadyVoted ? t("rematch.retractVote") : t("rematch.agree");
      refs.rematchBtn.setAttribute("aria-label", t("rematch.agreeAria", { label: refs.rematchBtn.textContent }));
    }
  } else {
    refs.rematchBtn.disabled = true;
    refs.rematchBtn.textContent = t("rematch.agree");
    refs.rematchVoteStatus.textContent = t("rematch.voteStatus", { votes: 0, required: 0 });
    refs.rematchBtn.setAttribute("aria-label", t("rematch.defaultAria"));
  }

  if (clientState.game.winner) {
    const winnerName = TEAM_LABELS[clientState.game.winner] || TEAM_META[clientState.game.winner].name;
    refs.statusMessage.textContent =
      clientState.rematchMode === "host"
        ? t("status.winnerHost", { winner: winnerName })
        : t("status.winnerVote", { winner: winnerName });
  } else if (pendingStep?.type === "discard") {
    const cardLabel = pendingStep.card?.label || t("status.turn.usedCard");
    refs.statusMessage.textContent = isPendingForMe("discard")
      ? t("status.turn.discardMine", { card: cardLabel })
      : t("status.turn.discardOther", { name: displayName(player?.name) || t("player.defaultName") });
  } else if (pendingStep?.type === "draw") {
    refs.statusMessage.textContent = isPendingForMe("draw")
      ? t("status.turn.drawMine")
      : t("status.turn.drawOther", { name: displayName(player?.name) || t("player.defaultName") });
  } else if (thinkingSeat) {
    refs.statusMessage.textContent = t("status.turn.thinking", { name: displayName(thinkingSeat.name) });
  } else if (clientState.yourRole === "spectator") {
    refs.statusMessage.textContent = t("status.turn.spectating", { name: displayName(player?.name) || t("player.defaultName") });
  } else if (isYourTurn()) {
    if (clientState.selectedCardId) {
      const card = selectedCard();
      if (card && clientState.legalTargets.length === 0 && card.action === "normal") {
        refs.statusMessage.textContent = t("status.turn.deadCard", { card: card.label });
      } else if (card) {
        refs.statusMessage.textContent = t("status.turn.selected", { card: card.label });
      }
    } else {
      refs.statusMessage.textContent = t("status.turn.yours");
    }
  } else {
    refs.statusMessage.textContent = t("status.turn.other", { name: displayName(player?.name) || t("status.turn.otherPlayer") });
  }

  refs.scoreRuby.textContent = t("status.sequences", { n: clientState.game.scores.A, required: 2 });
  refs.scoreCobalt.textContent = t("status.sequences", { n: clientState.game.scores.B, required: 2 });
  refs.deckCount.textContent = t("status.cardCount", { n: clientState.game.deckCount });
  refs.discardCount.textContent = t("status.cardCount", { n: clientState.game.discardCount });

  const me = yourPlayer();
  refs.handCaption.textContent = clientState.yourRole === "spectator"
    ? t("hand.captionSpectator")
    : me
      ? t("hand.captionMine", {
          name: displayName(me.name),
          team: TEAM_LABELS[me.team] || TEAM_META[me.team].name,
          turn: isYourTurn() ? t("hand.captionMyTurn") : t("hand.captionWaiting"),
        })
    : t("hand.captionNoSeat");

  refs.selectionHint.textContent =
    clientState.yourRole === "spectator"
      ? t("hand.selectionHint.spectator")
      : isPendingForMe("discard")
      ? t("hand.selectionHint.discard")
      : isPendingForMe("draw")
      ? t("hand.selectionHint.draw")
      : thinkingSeat
      ? t("hand.selectionHint.aiThinking")
      : selectedCardHint
        ? selectedCardHint
        : t("hand.selectionHint.default");

  refs.cancelSelectionBtn.disabled = !clientState.selectedCardId || Boolean(clientState.pendingStep);
  const card = selectedCard();
  refs.discardDeadBtn.disabled =
    !canChooseCard() ||
    !card ||
    card.action !== "normal" ||
    clientState.legalTargets.length > 0;

  refs.logList.replaceChildren();
  const logs = clientState.game?.logs || [];
  if (logs.length === 0) {
    const soloHintContext = isSoloContext();
    const logAction = soloHintContext
      ? {
          label: t("log.empty.soloAction"),
          title: t("log.empty.soloStartTitle"),
          onAction: () => {
            if (refs.startTestBtn) {
              refs.startTestBtn.focus();
              refs.startTestBtn.click();
            }
          },
        }
      : {
          label: t("log.empty.firstMove"),
          title: t("log.empty.firstMoveTitle"),
          onAction: () => {
            setFlashMessage(t("log.empty.firstMoveFlash"));
          },
        };
    refs.logList.appendChild(
      buildEmptyState(
        "li",
        "log-empty",
        "•",
        t("log.empty.title"),
        t("log.empty.inGameBody"),
        logAction
      )
    );
  }
  for (const entry of logs) {
    const item = document.createElement("li");
    item.textContent = engineText(entry);
    refs.logList.appendChild(item);
  }
  renderHistory();
  syncGameChrome();
}

function updatePageTitle() {
  const BASE_TITLE = t("title.base");
  const game = clientState.game;
  if (game?.winner) {
    document.title = t("title.winner", { team: TEAM_LABELS[game.winner] });
    return;
  }
  if (game?.phase === "playing" && clientState.yourRole === "player" && isYourTurn()) {
    document.title = t("title.yourTurn");
    return;
  }
  const baseTitle = t("title.base");
  if (document.title !== baseTitle) {
    document.title = baseTitle;
  }
}

function updateAppBadge() {
  if (!("setAppBadge" in navigator)) return;
  const game = clientState.game;
  const wantBadge =
    game?.phase === "playing" && clientState.yourRole === "player" && isYourTurn();
  try {
    if (wantBadge) {
      navigator.setAppBadge(1).catch(() => {});
    } else if ("clearAppBadge" in navigator) {
      navigator.clearAppBadge().catch(() => {});
    }
  } catch {
    // Badge API is best-effort; swallow unsupported browser errors.
  }
}

// Rate-limit render-error beacons rather than firing them once per session: a transient
// error early in the run used to permanently silence reports for the rest of the play
// session, and any later (potentially worse) failure was invisible to the operator.
const RENDER_ERROR_REPORT_COOLDOWN_MS = 10_000;
let lastRenderErrorReportAt = 0;

// Screen Wake Lock keeps the device awake while the user is mid-match. Without it, mobile
// users on a long thinking turn lose the display and have to wake the phone again — bad UX
// for a multiplayer turn-based game. The lock is released when the page is hidden (browser
// auto-releases it) and re-requested on visibilitychange. Permissions-Policy already allows
// `screen-wake-lock=(self)`.
let wakeLockSentinel = null;
async function acquireWakeLock() {
  if (!("wakeLock" in navigator) || typeof navigator.wakeLock?.request !== "function") return;
  if (wakeLockSentinel) return;
  try {
    wakeLockSentinel = await navigator.wakeLock.request("screen");
    wakeLockSentinel.addEventListener("release", () => {
      wakeLockSentinel = null;
    });
  } catch {
    // request can throw on user activation policy or if the OS denies; safe to ignore.
  }
}
async function releaseWakeLock() {
  if (!wakeLockSentinel) return;
  try {
    await wakeLockSentinel.release();
  } catch {
    // already released
  }
  wakeLockSentinel = null;
}
function syncWakeLock() {
  // Active match + tab visible + this tab owns the seat → lock; otherwise release.
  const active =
    clientState.roomPhase === "playing" &&
    clientState.yourRole === "player" &&
    !document.hidden &&
    !clientState.sessionTakenOver;
  if (active) {
    acquireWakeLock();
  } else {
    releaseWakeLock();
  }
}
document.addEventListener("visibilitychange", syncWakeLock);

function render() {
  const focusBefore = document.activeElement;
  try {
    refs.activeRoomCode.textContent = clientState.roomCode || t("share.notConnected");
    refs.flashMessage.textContent = clientState.flashMessage;
    syncFlashIdle();
    updateSoundButton();
    updateHapticsButton();
    updateFeedbackControls();
    updateWelcomeCreateLabel();
    renderDailySurfaces();
    updateHintButton();
    // The board's "AI 계산 중" pill is CSS content; it reads its text from this attribute.
    if (refs.boardPanel) refs.boardPanel.dataset.thinkingLabel = t("turn.aiThinking");
    if (tutorialMachine.active) {
      tutorialMachine.observe({
        selectedCard: Boolean(selectedCard()),
        pendingStep: clientState.pendingStep,
        currentTurnSeat: clientState.game?.currentSeatIndex ?? null,
        botThinkingSeatIndex: clientState.botThinkingSeatIndex,
      });
    }
    if (typeof maybeShowWelcome === "function") maybeShowWelcome();
    drawBoard();
    renderStatus();
    updateBoardSummary();
    updatePageTitle();
    updateAppBadge();
    syncWakeLock();
    // renderStatus() flips body[data-game] / [data-game-chrome], which can resize the board (the
    // phone layout grows it when a game starts). Re-sync the backing store now rather than one
    // ResizeObserver + rAF round trip later, so the first frames are never painted too small.
    if (syncBoardCanvasResolution()) drawBoard();
    syncHintCallout();
    maybeAutoFinishWinningTurn();
    restoreLostFocus(focusBefore);
  } catch (error) {
    // Never let a single broken render wedge the entire game loop. Beacon at most once per
    // RENDER_ERROR_REPORT_COOLDOWN_MS so a transient error does not silence late-session
    // reports, but a render that fails on every tick does not flood the endpoint either.
    const now = Date.now();
    if (now - lastRenderErrorReportAt >= RENDER_ERROR_REPORT_COOLDOWN_MS) {
      lastRenderErrorReportAt = now;
      try {
        reportClientError("render-error", error?.message || "render failure", { stack: error?.stack });
      } catch {
        // swallow: telemetry must never rethrow
      }
    }
  }
}

// Controls that handle Enter / Space / arrows themselves. The board canvas is focusable but
// is driven by the game keys.
function ownsNavigationKeys(element) {
  if (!(element instanceof Element) || element === document.body || element === canvas) return false;
  return Boolean(element.closest('button, a[href], select, summary, [role="button"], [role="tab"], [role="link"]'));
}

// A render rebuilds the hand and hides the start, step and rematch buttons. When that takes
// away the focused control, move focus to what the turn needs next instead of dropping it to
// <body> (keyboard and screen-reader users had to Tab from the top after every step).
function restoreLostFocus(previous) {
  if (!(previous instanceof HTMLElement) || previous === document.body) return;
  const lost =
    !previous.isConnected || previous.disabled || Boolean(previous.closest("[hidden]")) || previous.getClientRects().length === 0;
  if (!lost) return;
  const current = document.activeElement;
  if (current && current !== document.body && current !== previous) return;
  nextFocusTarget()?.focus({ preventScroll: true });
}

function nextFocusTarget() {
  if (!clientState.game || clientState.yourRole === "spectator") return null;
  if (isYourTurn()) {
    const step = clientState.pendingStep?.type;
    if (step === "discard" && refs.discardPileBtn && !refs.discardPileBtn.disabled) return refs.discardPileBtn;
    if (step === "draw" && refs.deckPileBtn && !refs.deckPileBtn.disabled) return refs.deckPileBtn;
    const card = refs.handContainer.querySelectorAll(".card-button")[clientState.keyboardHandIndex];
    if (card && !card.disabled) return card;
  }
  return canvas.getClientRects().length > 0 ? canvas : null;
}

function updateBoardSummary() {
  const summary = document.getElementById("board-state-summary");
  if (!summary) return;
  const game = clientState.game;
  if (!game) {
    summary.textContent = t("board.summary.notStarted");
    return;
  }
  const board = game.board || [];
  const rubyChips = board.filter((cell) => cell?.chip === "A").length;
  const cobaltChips = board.filter((cell) => cell?.chip === "B").length;
  const rubyScore = game.scores?.A ?? 0;
  const cobaltScore = game.scores?.B ?? 0;
  const currentPlayer = game.players?.find((player) => player.seatIndex === game.currentSeatIndex);
  const turnText = currentPlayer
    ? t("board.summary.turn", { name: displayName(currentPlayer.name), team: TEAM_LABELS[currentPlayer.team === "A" ? "A" : "B"] })
    : "";
  const winnerText = game.winner ? t("board.summary.winner", { team: TEAM_LABELS[game.winner === "A" ? "A" : "B"] }) : "";
  const countsText = t("board.summary.counts", {
    rubyChips,
    rubyScore,
    cobaltChips,
    cobaltScore,
    deck: game.deckCount,
    discard: game.discardCount,
  });
  summary.textContent = `${winnerText} ${turnText} ${countsText}`.trim();
}

function handleBoardClick(event) {
  // The click a finished touch-aim gesture produces: that gesture already placed (or cancelled).
  if (touchAim.consumeClick()) {
    return;
  }
  if (!canChooseCard()) {
    return;
  }

  const card = selectedCard();
  if (!card) {
    return;
  }

  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const scaleY = canvas.height / rect.height;
  const x = (event.clientX - rect.left) * scaleX;
  const y = (event.clientY - rect.top) * scaleY;
  const cellSize = canvas.width / BOARD_SIZE;
  const col = Math.min(BOARD_SIZE - 1, Math.max(0, Math.floor(x / cellSize)));
  const row = Math.min(BOARD_SIZE - 1, Math.max(0, Math.floor(y / cellSize)));
  const targetCellId = row * BOARD_SIZE + col;

  if (!clientState.legalTargets.includes(targetCellId)) {
    playSound("error");
    return;
  }

  placeSelectedCardAt(targetCellId);
}

// Shared by the board click and the touch-aim release (client/touch-aim.js).
function placeSelectedCardAt(targetCellId) {
  const card = selectedCard();
  if (!card || !canChooseCard() || !clientState.legalTargets.includes(targetCellId)) {
    return;
  }
  animateCardToPoint(card.id, pointForBoardCell(targetCellId), "board");
  if (!playJackFeedback(card)) {
    playSound("tap");
  }
  sendSocket({
    type: "play_card",
    cardId: card.id,
    targetCellId,
  });
}

function toggleFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen().catch(() => {});
    return;
  }
  document.exitFullscreen().catch(() => {});
}

function serializeState() {
  return JSON.stringify({
    roomCode: clientState.roomCode,
    phase: clientState.roomPhase,
    localMode: clientState.localMode,
    dailyChallenge: clientState.dailyChallenge,
    yourRole: clientState.yourRole,
    inviteUrl: clientState.roomCode ? buildInviteUrl() : "",
    spectatorInviteUrl: clientState.roomCode ? buildInviteUrl(clientState.roomCode, "spectator") : "",
    yourSeatIndex: clientState.yourSeatIndex,
    teamSize: clientState.teamSize,
    requiredPlayers: requiredPlayerCount(),
    occupiedSeats: occupiedSeatCount(),
    preferredTeamSize: clientState.preferredTeamSize,
    spectatorCount: clientState.spectatorCount,
    spectators: clientState.spectators,
    allowSpectators: clientState.allowSpectators,
    botThinkingSeatIndex: clientState.botThinkingSeatIndex,
    botDifficulty: clientState.botDifficulty,
    rematchMode: clientState.rematchMode,
    rematchVotes: clientState.rematchVoteSeatIndexes,
    rematchRequiredVotes: clientState.rematchRequiredVotes,
    pendingStep: clientState.pendingStep,
    discardTopCard: clientState.game?.discardTopCard?.label ?? null,
    currentTurnSeat: clientState.game?.currentSeatIndex ?? null,
    currentTurnPlayer: currentPlayer()?.name ?? null,
    winner: clientState.game?.winner ?? null,
    matchHistory: clientState.matchHistory,
    selectedCard: selectedCard()?.label ?? null,
    legalTargets: clientState.legalTargets,
    scores: clientState.game?.scores ?? { A: 0, B: 0 },
    yourHand: yourHand().map((card) => card.label),
    board: clientState.game?.board ?? [],
  });
}

refs.createForm.addEventListener("submit", handleCreateRoom);
if (refs.createRoomBtn) {
  refs.createRoomBtn.setAttribute("aria-describedby", "welcome-mode-banner");
}
refs.quickMatchBtn?.addEventListener("click", () => handleQuickMatchClick());
refs.dailyChallengeBtn?.addEventListener("click", () => startOfflineSolo({ daily: true }));
refs.shareDailyBtn?.addEventListener("click", () => {
  shareDailyResult();
});
refs.shareModeBtn?.addEventListener("click", () => {
  shareModeResult();
});
refs.welcomeTutorialBtn?.addEventListener("click", startTutorial);
refs.helpTutorialBtn?.addEventListener("click", startTutorial);
refs.tutorialNextBtn?.addEventListener("click", () => tutorialMachine.next());
refs.tutorialSkipBtn?.addEventListener("click", () => tutorialMachine.finish("skipped"));
updateTutorialEntryPoints();
refs.joinForm.addEventListener("submit", handleJoinRoom);
if (refs.joinRoomBtn) {
  refs.joinRoomBtn.setAttribute("aria-describedby", "welcome-mode-banner");
}

function sendChatMessage(rawText) {
  const text = normalizeChatText(rawText);
  if (!text) return;
  if (!clientState.roomCode || clientState.localMode) {
    setChatFeedback(t("chat.feedback.soloOnlyError"), "error");
    render();
    return;
  }

  const now = Date.now();
  const repeatWindow = now - clientState.chatLastSentAt;
  if (repeatWindow < CHAT_REPEAT_COOLDOWN_MS && text === clientState.chatLastMessage) {
    setChatFeedback(t("chat.feedback.repeat"), "error");
    render();
    return;
  }
  const remainingCooldown = getChatSendCooldownMs();
  if (remainingCooldown > 0) {
    const seconds = Math.max(1, Math.ceil(remainingCooldown / 1000));
    setChatFeedback(t("chat.feedback.cooldown", { s: seconds }), "error");
    render();
    return;
  }

  sendSocket({ type: "send_chat", text });
  clientState.chatLastSentAt = now;
  clientState.chatLastMessage = text;
  clientState.chatCooldownUntil = now + CHAT_COOLDOWN_MS;
  refs.chatInput.value = "";
  if (refs.chatCharCount) {
    refs.chatCharCount.textContent = `0 / ${CHAT_MAX_LENGTH}`;
  }
  updateChatUi();
  setChatFeedback(t("chat.feedback.sent"), "info");
  render();
}

// Tapping 전송 must not take focus from the input: on phones the blur closed the keyboard and
// re-laid the chat sheet under the finger (the click then missed the button). Keeping focus in
// the input also lets the player keep typing.
refs.chatSendBtn?.addEventListener("pointerdown", (event) => {
  if (document.activeElement === refs.chatInput) {
    event.preventDefault();
  }
});

refs.chatForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  sendChatMessage(refs.chatInput?.value || "");
});
for (const button of refs.emojiButtons || []) {
  button.addEventListener("click", () => {
    const text = button.dataset.chatEmoji;
    if (!text) return;
    sendChatMessage(text);
  });
}
for (const button of refs.chatPhraseButtons || []) {
  button.addEventListener("click", () => {
    const text = button.dataset.chatPhrase;
    if (!text) return;
    sendChatMessage(text);
  });
}
refs.chatInput?.addEventListener("input", updateChatUi);
refs.copyRoomBtn.addEventListener("click", () => {
  copyRoomLink().catch(() => {
    setFlashMessage(t("share.copyLinkFailed"));
    render();
  });
});
refs.copySpectatorLinkBtn.addEventListener("click", () => {
  copySpectatorLink().catch(() => {
    setFlashMessage(t("share.copySpectatorFailed"));
    render();
  });
});
refs.copyCodeBtn.addEventListener("click", () => {
  copyRoomCode().catch(() => {
    setFlashMessage(t("share.copyCodeFailed"));
    render();
  });
});
refs.activeRoomCode?.addEventListener("click", () => {
  if (!clientState.roomCode || clientState.localMode) return;
  copyRoomCode(refs.activeRoomCode).catch(() => {
    setFlashMessage(t("share.copyCodeFailed"));
    render();
  });
});
refs.openRoomLink?.addEventListener("click", (event) => {
  if (!clientState.roomCode || clientState.localMode) {
    event.preventDefault();
    setFlashMessage(t("share.openLinkNoRoom"));
    return;
  }
});
refs.roomLinkPreview?.addEventListener("click", () => {
  if (!clientState.roomCode || clientState.localMode) return;
  copyRoomLink().catch(() => {
    setFlashMessage(t("share.copyLinkFailed"));
    render();
  });
});
refs.leaveRoomBtn?.addEventListener("click", leaveCurrentRoom);
refs.shareRoomBtn.addEventListener("click", () => {
  shareRoom().catch((error) => {
    // User-cancelled share sheets are now swallowed inside shareRoom(), so any error here is a real failure.
    setFlashMessage(t("share.sheetFailed"));
    void error;
    copyRoomLink().catch(() => render());
  });
});
refs.installAppBtn.addEventListener("click", () => {
  closeSettingsMenu();
  installApp().catch(() => {
    setFlashMessage(t("install.failed"));
    render();
  });
});
refs.notificationToggleBtn.addEventListener("click", () => {
  toggleTurnNotifications()
    .then(() => render())
    .catch(() => {
      setFlashMessage(t("notify.changeFailed"));
      render();
    });
});
refs.soundToggleBtn.addEventListener("click", toggleSound);
refs.hapticsToggleBtn?.addEventListener("click", toggleHaptics);
refs.soundVolumeSlider?.addEventListener("input", (event) => {
  setSoundVolume(event.currentTarget?.value ?? event.target?.value);
});
refs.soundVolumeSlider?.addEventListener("change", () => {
  saveSessionMeta();
});
refs.hapticIntensitySlider?.addEventListener("input", (event) => {
  setHapticsIntensity(event.currentTarget?.value ?? event.target?.value);
});
refs.hapticIntensitySlider?.addEventListener("change", () => {
  saveSessionMeta();
});
updateHapticsButton();
attachMediaUnlockListeners();

function resolveInitialTheme() {
  const stored = safeLocalStorage.get(STORAGE_KEYS.theme);
  if (stored === "dark" || stored === "light") {
    return stored;
  }
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function applyTheme(theme) {
  if (theme === "dark") {
    document.documentElement.setAttribute("data-theme", "dark");
  } else {
    document.documentElement.removeAttribute("data-theme");
  }
  if (refs.themeToggleBtn) {
    const isDark = theme === "dark";
    // The settings row reads "다크 모드" next to a switch: keep that name and the moon, and let
    // aria-pressed carry the state (it used to say "라이트 모드 켜기" while pressed).
    setToggleIcon(refs.themeToggleBtn, "moon");
    refs.themeToggleBtn.setAttribute("aria-pressed", String(isDark));
    refs.themeToggleBtn.setAttribute("aria-label", t("settings.darkMode"));
    refs.themeToggleBtn.title = t("settings.darkMode");
  }
}

function toggleTheme() {
  const current = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
  const next = current === "dark" ? "light" : "dark";
  safeLocalStorage.set(STORAGE_KEYS.theme, next);
  applyTheme(next);
  drawBoard();
  announcePolite(next === "dark" ? t("settings.announce.dark") : t("settings.announce.light"));
}

applyTheme(resolveInitialTheme());
refs.themeToggleBtn?.addEventListener("click", toggleTheme);

// English UI toggle (i18n). Korean stays the product default; this only *adds* English as a
// persisted opt-in, mirroring the theme-toggle pattern above. The Korean text authored in
// index.html is the shipped default, so a pre-boot / no-JS render stays Korean.
function updateLocaleToggleButton() {
  if (!refs.localeToggleBtn) return;
  const isEnglish = activeLocale() === "en";
  // The row shows the *current* language as its value (settings.language.current, translated by
  // applyStaticTranslations); the accessible name stays intent-forward ("Switch to …").
  refs.localeToggleBtn.setAttribute("aria-pressed", String(isEnglish));
  refs.localeToggleBtn.setAttribute(
    "aria-label",
    isEnglish ? t("topbar.locale.toKorean.aria") : t("topbar.locale.toEnglish.aria")
  );
  refs.localeToggleBtn.title = isEnglish ? t("topbar.locale.toKorean.title") : t("topbar.locale.toEnglish.title");
}

function applyLocale(locale, { announce = false } = {}) {
  setLocale(locale);
  document.documentElement.lang = activeLocale();
  applyStaticTranslations(document);
  updateLocaleToggleButton();
  applyTheme(document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light");
  // Copy that is set once (boot or input events) rather than by render(): the default name,
  // the guided-play tooltip, the help build label, a boot prompt still in the flash line and
  // the name-field hints.
  syncDefaultPlayerNames();
  updateTutorialEntryPoints();
  renderBuildVersion();
  retranslateIdleFlash();
  if (tutorialMachine.active && tutorialMachine.step) {
    renderTutorialStep(tutorialMachine.step, tutorialMachine.stepIndex);
  }
  // Re-run the dynamic render pass so t()-routed labels (bot mode, stats, status) refresh.
  if (typeof render === "function") {
    render();
  }
  handleCreateNameInput();
  handleJoinNameInput();
  // Re-translate the join-code hint surface, which is driven by input events rather than the
  // render pass, so a mid-typing locale toggle repaints its neutral/invalid/valid copy.
  if (typeof updateJoinCodeValidity === "function" && refs.joinCode) {
    updateJoinCodeValidity();
  }
  if (announce) {
    announcePolite(
      activeLocale() === "en" ? t("topbar.locale.switchedToEnglish") : t("topbar.locale.switchedToKorean")
    );
  }
}

function toggleLocale() {
  const next = activeLocale() === "en" ? "ko" : "en";
  safeLocalStorage.set(STORAGE_KEYS.locale, next);
  applyLocale(next, { announce: true });
}

// Boot: adopt any persisted locale. getLocale() reads through the guarded default storage.
getLocale();
document.documentElement.lang = activeLocale();
updateLocaleToggleButton();
if (activeLocale() !== "ko") {
  // Only repaint static nodes when the user previously chose English; the ko default is
  // already the authored content, so a fresh ko session skips this work.
  applyStaticTranslations(document);
}
refs.localeToggleBtn?.addEventListener("click", toggleLocale);

// Settings popover (top bar). A non-modal disclosure dialog: the trigger carries
// aria-haspopup="dialog" + aria-expanded, opening moves focus to the first enabled item,
// Escape / outside click / tabbing away closes it, and Escape returns focus to the trigger.
// The sound/haptics/notification/theme/locale/install buttons keep their ids + aria-pressed
// contracts; they simply live inside this panel instead of the crowded icon row.
function isSettingsMenuOpen() {
  return Boolean(refs.settingsMenuPanel && !refs.settingsMenuPanel.hidden);
}

function openSettingsMenu() {
  if (!refs.settingsMenuPanel || !refs.settingsMenuBtn) return;
  refs.settingsMenuPanel.hidden = false;
  refs.settingsMenuBtn.setAttribute("aria-expanded", "true");
  const firstItem = [...refs.settingsMenuPanel.querySelectorAll("button")].find(
    (button) => !button.hidden && !button.disabled
  );
  firstItem?.focus();
}

function closeSettingsMenu({ restoreFocus = false } = {}) {
  if (!refs.settingsMenuPanel || !refs.settingsMenuBtn || refs.settingsMenuPanel.hidden) return;
  refs.settingsMenuPanel.hidden = true;
  refs.settingsMenuBtn.setAttribute("aria-expanded", "false");
  if (restoreFocus) {
    refs.settingsMenuBtn.focus();
  }
}

refs.settingsMenuBtn?.addEventListener("click", () => {
  if (isSettingsMenuOpen()) {
    closeSettingsMenu({ restoreFocus: true });
  } else {
    openSettingsMenu();
  }
});

document.addEventListener(
  "keydown",
  (event) => {
    if (event.key === "Escape" && isSettingsMenuOpen()) {
      event.preventDefault();
      event.stopPropagation();
      closeSettingsMenu({ restoreFocus: true });
    }
  },
  true
);

document.addEventListener("pointerdown", (event) => {
  if (!isSettingsMenuOpen()) return;
  const wrapper = refs.settingsMenuBtn?.parentElement;
  if (wrapper && event.target instanceof Node && !wrapper.contains(event.target)) {
    closeSettingsMenu();
  }
});

// ---- P3a — viewport-locked game layout: in-game chrome controller ------------------------
// Presentation only (no game state). During play/finished the page is locked to the viewport
// (styles.css "P3a"), so:
//   - the room/host settings (.gateway-panel: team size, AI level, spectators, rematch mode,
//     invite/copy/share/leave) become a sheet opened from #game-settings-btn;
//   - chat / game log / spectators / match history share one tabbed panel in the side column,
//     which becomes a drawer (#game-panels-btn) where the side column does not fit;
//   - #turn-steps tracks select -> place -> discard -> draw for the local player;
//   - flash messages also surface as a short-lived board toast (#flash-message stays the
//     aria-live region, so the toast is aria-hidden).
// Every moved control keeps its id, aria contract, and existing handler.
const GAME_SIDE_TABS = ["chat", "log", "spectators", "history"];
const GAME_SIDE_TAB_PANELS = {
  chat: "chat-panel",
  log: "log-panel",
  spectators: "spectator-panel",
  history: "history-panel",
};
const TURN_STEP_ORDER = ["select", "place", "discard", "draw"];
const GAME_TOAST_MS = 3600;

function isGameChromeActive() {
  const phase = clientState.game?.phase;
  return Boolean(clientState.roomCode) && (phase === "playing" || phase === "finished");
}

function isFocusInGameOverlay(element) {
  if (!(element instanceof Element)) return false;
  return (
    (gameChrome.sheetOpen && Boolean(refs.gatewayPanel?.contains(element))) ||
    (gameChrome.drawerOpen && Boolean(refs.gameSidePanels?.contains(element)))
  );
}

function setDialogSemantics(element, open, labelledBy) {
  if (!element) return;
  if (open) {
    element.setAttribute("role", "dialog");
    element.setAttribute("aria-modal", "false");
    element.setAttribute("aria-labelledby", labelledBy);
  } else {
    element.removeAttribute("role");
    element.removeAttribute("aria-modal");
    element.removeAttribute("aria-labelledby");
  }
}

function setGameSheetOpen(open, { restoreFocus = false } = {}) {
  const next = Boolean(open) && isGameChromeActive();
  if (next === gameChrome.sheetOpen) return;
  if (next && gameChrome.drawerOpen) {
    setGamePanelsOpen(false);
  }
  gameChrome.sheetOpen = next;
  document.body.dataset.gameSheet = next ? "open" : "closed";
  refs.gameSettingsBtn?.setAttribute("aria-expanded", String(next));
  setDialogSemantics(refs.gatewayPanel, next, "game-sheet-title");
  if (next) {
    if (refs.gatewayPanel) refs.gatewayPanel.scrollTop = 0;
    refs.gameSheetCloseBtn?.focus();
  } else if (restoreFocus) {
    refs.gameSettingsBtn?.focus();
  }
}

function setGamePanelsOpen(open, { restoreFocus = false } = {}) {
  const next = Boolean(open) && isGameChromeActive();
  if (next === gameChrome.drawerOpen) return;
  if (next && gameChrome.sheetOpen) {
    setGameSheetOpen(false);
  }
  gameChrome.drawerOpen = next;
  document.body.dataset.sideDrawer = next ? "open" : "closed";
  refs.gamePanelsBtn?.setAttribute("aria-expanded", String(next));
  setDialogSemantics(refs.gameSidePanels, next, "game-side-title");
  syncChatUnread();
  if (next) {
    refs.sideTabs.find((tab) => tab.dataset.sideTab === gameChrome.tab)?.focus();
  } else if (restoreFocus) {
    refs.gamePanelsBtn?.focus();
  }
}

function setGameSideTab(tab, { focus = false } = {}) {
  if (!GAME_SIDE_TABS.includes(tab)) return;
  gameChrome.tab = tab;
  document.body.dataset.sideTab = tab;
  for (const button of refs.sideTabs) {
    const selected = button.dataset.sideTab === tab;
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
    if (selected && focus) button.focus();
  }
  if (tab === "chat" && refs.chatLog) {
    refs.chatLog.scrollTop = refs.chatLog.scrollHeight;
    syncChatUnread();
  }
}

function currentTurnStep() {
  if (clientState.game?.phase !== "playing" || clientState.yourRole === "spectator" || !isYourTurn()) {
    return null;
  }
  const pending = clientState.pendingStep?.type;
  if (pending === "discard" || pending === "draw") return pending;
  return clientState.selectedCardId != null ? "place" : "select";
}

function syncTurnSteps() {
  const step = currentTurnStep();
  const currentIndex = step ? TURN_STEP_ORDER.indexOf(step) : -1;
  document.body.dataset.turnStep = step || "none";
  for (const item of refs.turnSteps) {
    const index = TURN_STEP_ORDER.indexOf(item.dataset.turnStep);
    const state = currentIndex < 0 ? "todo" : index < currentIndex ? "done" : index === currentIndex ? "current" : "todo";
    if (item.dataset.state !== state) item.dataset.state = state;
    if (state === "current") {
      item.setAttribute("aria-current", "step");
    } else {
      item.removeAttribute("aria-current");
    }
  }
}

function syncGameChrome() {
  const active = isGameChromeActive();
  const wasActive = document.body.dataset.gameChrome === "on";
  document.body.dataset.gameChrome = active ? "on" : "off";
  if (active && !wasActive && (window.scrollY || window.scrollX)) {
    // The locked game shell cannot be scrolled, so never enter it part-way down the page.
    window.scrollTo({ top: 0, left: 0, behavior: "auto" });
  }
  if (active && !wasActive && !gameChrome.tabChosen) {
    // Offline solo has nobody to chat with: open on the game log until the player picks a tab.
    setGameSideTab(clientState.localMode ? "log" : "chat");
  }
  if (!active) {
    setGameSheetOpen(false);
    setGamePanelsOpen(false);
  }
  if (!document.body.dataset.sideTab) {
    setGameSideTab(gameChrome.tab);
  }
  // Tabpanel semantics only while the tabs are the way to reach the panels.
  for (const [tab, panelId] of Object.entries(GAME_SIDE_TAB_PANELS)) {
    const panel = document.getElementById(panelId);
    if (!panel) continue;
    if (active) {
      if (panel.getAttribute("role") !== "tabpanel") {
        panel.setAttribute("role", "tabpanel");
        panel.setAttribute("aria-labelledby", `side-tab-${tab}`);
      }
    } else if (panel.hasAttribute("role")) {
      panel.removeAttribute("role");
      panel.removeAttribute("aria-labelledby");
    }
  }
  syncTurnSteps();
}

function showGameToast(message) {
  const toast = refs.gameToast;
  if (!toast || !message || !isGameChromeActive() || isIdleFlashMessage(message)) return;
  toast.textContent = message;
  toast.hidden = false;
  toast.dataset.visible = "true";
  window.clearTimeout(gameChrome.toastTimer);
  gameChrome.toastTimer = window.setTimeout(() => {
    toast.dataset.visible = "false";
    toast.hidden = true;
  }, GAME_TOAST_MS);
}

refs.gameSettingsBtn?.addEventListener("click", () => {
  if (gameChrome.sheetOpen) {
    setGameSheetOpen(false, { restoreFocus: true });
  } else {
    setGameSheetOpen(true);
  }
});
refs.gameSheetCloseBtn?.addEventListener("click", () => setGameSheetOpen(false, { restoreFocus: true }));
refs.gamePanelsBtn?.addEventListener("click", () => {
  if (gameChrome.drawerOpen) {
    setGamePanelsOpen(false, { restoreFocus: true });
  } else {
    setGamePanelsOpen(true);
  }
});
refs.gamePanelsCloseBtn?.addEventListener("click", () => setGamePanelsOpen(false, { restoreFocus: true }));

for (const button of refs.sideTabs) {
  button.addEventListener("click", () => {
    gameChrome.tabChosen = true;
    setGameSideTab(button.dataset.sideTab);
  });
}

refs.sideTabList?.addEventListener("keydown", (event) => {
  const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
  if (!keys.includes(event.key)) return;
  event.preventDefault();
  event.stopPropagation();
  const index = GAME_SIDE_TABS.indexOf(gameChrome.tab);
  const last = GAME_SIDE_TABS.length - 1;
  const nextIndex =
    event.key === "Home" ? 0 : event.key === "End" ? last : event.key === "ArrowRight" ? (index + 1) % (last + 1) : (index + last) % (last + 1);
  gameChrome.tabChosen = true;
  setGameSideTab(GAME_SIDE_TABS[nextIndex], { focus: true });
});

document.addEventListener(
  "keydown",
  (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || isSettingsMenuOpen()) return;
    const modalOpen = [refs.helpModal, refs.statsModal, refs.modesModal, refs.replayModal].some(
      (modal) => modal && !modal.hidden
    );
    if (modalOpen) return;
    if (gameChrome.sheetOpen) {
      event.preventDefault();
      event.stopPropagation();
      setGameSheetOpen(false, { restoreFocus: true });
    } else if (gameChrome.drawerOpen) {
      event.preventDefault();
      event.stopPropagation();
      setGamePanelsOpen(false, { restoreFocus: true });
    }
  },
  true
);

// Tabbing out of the sheet/drawer closes it (same contract as the top-bar settings popover), so
// keyboard focus never ends up behind the scrim.
refs.gatewayPanel?.addEventListener("focusout", (event) => {
  const next = event.relatedTarget;
  if (!gameChrome.sheetOpen || !(next instanceof Node)) return;
  if (!refs.gatewayPanel.contains(next) && !refs.gameSettingsBtn?.contains(next)) setGameSheetOpen(false);
});
refs.gameSidePanels?.addEventListener("focusout", (event) => {
  const next = event.relatedTarget;
  if (!gameChrome.drawerOpen || !(next instanceof Node)) return;
  if (!refs.gameSidePanels.contains(next) && !refs.gamePanelsBtn?.contains(next)) setGamePanelsOpen(false);
});

// Outside pointerdown closes the sheet/drawer (the trigger's own click toggles it).
document.addEventListener("pointerdown", (event) => {
  if (!(event.target instanceof Node)) return;
  // A tap on the scrim leaves nothing focused once the panel hides; send focus back to the
  // trigger when it was inside the panel.
  if (gameChrome.sheetOpen && !refs.gatewayPanel?.contains(event.target) && !refs.gameSettingsBtn?.contains(event.target)) {
    setGameSheetOpen(false, { restoreFocus: Boolean(refs.gatewayPanel?.contains(document.activeElement)) });
  }
  if (gameChrome.drawerOpen && !refs.gameSidePanels?.contains(event.target) && !refs.gamePanelsBtn?.contains(event.target)) {
    setGamePanelsOpen(false, { restoreFocus: Boolean(refs.gameSidePanels?.contains(document.activeElement)) });
  }
});

refs.settingsMenuBtn?.parentElement?.addEventListener("focusout", (event) => {
  const wrapper = event.currentTarget;
  const next = event.relatedTarget;
  if (isSettingsMenuOpen() && next instanceof Node && !wrapper.contains(next)) {
    closeSettingsMenu();
  }
});

// Room code inputs are ASCII-only and should visually feel uppercase as the user types.
// The hint element doubles as the error surface: the validation flow swaps to error text on
// bad input and restores the neutral copy on recovery. Every hint below is resolved through
// t() at call time so a locale toggle re-translates it.
// Neutral placeholder; mirrors the static [data-i18n] gateway.roomCodeHint key.
function joinCodeHintDefault() {
  return t("gateway.roomCodeHint");
}
let lastJoinCodeLiveMessage = "";

function announceJoinCodeHint(message) {
  const nextMessage = message || "";
  if (!refs.joinCodeLiveFeedback || nextMessage === lastJoinCodeLiveMessage) {
    return;
  }
  lastJoinCodeLiveMessage = nextMessage;
  if (refs.joinCodeLiveFeedback) {
    refs.joinCodeLiveFeedback.textContent = nextMessage;
  }
}

function clearJoinServerErrorHint() {
  if (!refs.joinCode) return;
  refs.joinCode.removeAttribute("aria-invalid");
  if (refs.joinCodeHint) {
    refs.joinCodeHint.textContent = joinCodeHintDefault();
  }
  lastJoinCodeLiveMessage = "";
}

function applyJoinServerErrorHint(message = "") {
  if (!refs.joinCode) return;
  const text = String(message || "");
  if (text.includes("존재하지 않는 방 코드입니다.") || text.includes("존재하지 않는 방")) {
    refs.joinCode.setAttribute("aria-invalid", "true");
    if (refs.joinCodeHint) {
      refs.joinCodeHint.textContent = t("join.serverNotFound");
      announceJoinCodeHint(t("join.serverNotFound"));
    }
    return;
  }

  if (text.includes("방이 가득 찼고 관전 입장이 닫혀 있습니다.")) {
    refs.joinCode.setAttribute("aria-invalid", "true");
    if (refs.joinCodeHint) {
      refs.joinCodeHint.textContent = t("join.serverFullRoom");
      announceJoinCodeHint(t("join.serverFullRoom"));
    }
    return;
  }
  if (text.includes("이 방은 현재 관전 입장이 닫혀 있습니다.") || text.includes("관전 입장이 닫혀 있습니다")) {
    refs.joinCode.setAttribute("aria-invalid", "true");
    if (refs.joinCodeHint) {
      refs.joinCodeHint.textContent = t("join.serverSpectatorClosed");
      announceJoinCodeHint(t("join.serverSpectatorClosed"));
    }
    return;
  }

  if (
    text.includes("재접속할 저장된 좌석이나 관전 권한이 없습니다.") ||
    text.includes("재접속할 저장된 좌석이 없습니다.") ||
    text.includes("재접속할 방을 찾지 못했습니다.") ||
    text.includes("재접속 정보가 올바르지 않습니다")
  ) {
    if (refs.joinCode) {
      refs.joinCode.setAttribute("aria-invalid", "true");
    }
    if (refs.joinCodeHint) {
      refs.joinCodeHint.textContent = t("join.serverReconnectMissing");
      announceJoinCodeHint(t("join.serverReconnectMissing"));
    }
  }
}

function updateJoinCodeValidity(hasInvalidCharacters = false) {
  if (!refs.joinCode) return;
  const rawValue = refs.joinCode.value || "";
  const value = normalizeRoomCodeDraft(rawValue);
  const hasInputCharacters =
    hasInvalidCharacters || /[^A-Za-z0-9]/.test(rawValue);
  const hint = refs.joinCodeHint;
  // Empty stays neutral — pre-typing aria-invalid would set off SR alerts before the user
  // has had a chance to do anything, which is hostile UX. Only flip to invalid once the
  // user has committed at least one character that doesn't yet meet the 4-6 length range.
  if (value.length === 0) {
    refs.joinCode.removeAttribute("aria-invalid");
    if (hint) hint.textContent = joinCodeHintDefault();
    announceJoinCodeHint("");
    return;
  }
  if (value.length < 4) {
    refs.joinCode.setAttribute("aria-invalid", "true");
    const message = hasInputCharacters ? t("join.invalidChars") : t("join.codeInvalid");
    if (hint) hint.textContent = message;
    announceJoinCodeHint(message);
    return;
  }
  if (hasInputCharacters) {
    refs.joinCode.setAttribute("aria-invalid", "true");
    if (hint) hint.textContent = t("join.invalidChars");
    announceJoinCodeHint(t("join.invalidChars"));
    return;
  }
  refs.joinCode.removeAttribute("aria-invalid");
  // Persistent hint reverts to the neutral format copy on recovery (matches the empty/reset
  // branch and pre-i18n behavior). Readiness is surfaced only as a transient SR announcement.
  if (hint) hint.textContent = joinCodeHintDefault();
  announceJoinCodeHint(t("join.codeValid"));
}

function hasValidJoinName() {
  return sanitizePlayerName(refs.joinName?.value || "").length > 0;
}

function hasValidCreateName() {
  return sanitizePlayerName(refs.createName?.value || "").length > 0;
}

function hasValidJoinCode() {
  if (!refs.joinCode) return false;
  const code = normalizeRoomCodeDraft(refs.joinCode.value);
  return code.length >= 4 && code.length <= 6;
}

function refreshCreateFormState() {
  if (!refs.createRoomBtn) return;
  if (refs.createRoomBtn.dataset.staticDisabled === "true") {
    refs.createRoomBtn.disabled = true;
    return;
  }
  const canCreate = !isOfflineOnlyRuntime() && clientState.socketReady && hasValidCreateName();
  refs.createRoomBtn.disabled = !canCreate;
  if (!canCreate && !isOfflineOnlyRuntime() && clientState.socketReady) {
    refs.createRoomBtn.title = hasValidCreateName()
      ? t("gateway.createRoom.needName")
      : t("gateway.nameHint.error");
    return;
  }
  if (!clientState.socketReady) {
    refs.createRoomBtn.title = t("conn.lostRetry");
  }
}

function refreshJoinFormState() {
  if (!refs.joinRoomBtn) return;
  if (refs.joinRoomBtn.dataset.staticDisabled === "true") {
    refs.joinRoomBtn.disabled = true;
    return;
  }
  const canJoin =
    !isOfflineOnlyRuntime() &&
    clientState.socketReady &&
    hasValidJoinCode() &&
    hasValidJoinName();
  refs.joinRoomBtn.disabled = !canJoin;
  if (!canJoin && !isOfflineOnlyRuntime() && clientState.socketReady) {
    refs.joinRoomBtn.title = hasValidJoinCode()
      ? t("gateway.joinRoom.needName")
      : t("gateway.joinRoom.codeFormat");
    return;
  }
  if (!clientState.socketReady) {
    refs.joinRoomBtn.title = t("conn.lostRetry");
  }
}

function handleCreateNameInput() {
  if (!refs.createName || !refs.createNameHint) {
    refreshCreateFormState();
    return;
  }
  const isValid = hasValidCreateName();
  if (isValid) {
    refs.createName.removeAttribute("aria-invalid");
    refs.createNameHint.textContent = t("gateway.nameHint.length");
    return;
  }
  refs.createName.setAttribute("aria-invalid", "true");
  refs.createNameHint.textContent = t("gateway.nameHint.error");
  refreshCreateFormState();
}

function handleJoinNameInput() {
  if (!refs.joinName || !refs.joinNameHint) {
    refreshJoinFormState();
    return;
  }
  const isValid = hasValidJoinName();
  if (isValid) {
    refs.joinName.removeAttribute("aria-invalid");
    refs.joinNameHint.textContent = t("gateway.nameHint");
    refreshJoinFormState();
    return;
  }
  refs.joinName.setAttribute("aria-invalid", "true");
  refs.joinNameHint.textContent = t("gateway.nameHint.error");
  refreshJoinFormState();
}

function handleJoinCodeInput() {
  if (!refs.joinCode) return;
  const hasInvalidCharacters = /[^A-Za-z0-9]/.test(refs.joinCode.value || "");
  const caret = refs.joinCode.selectionStart;
  const normalized = normalizeJoinCodeInput(refs.joinCode.value);
  if (refs.joinCode.value !== normalized) {
    refs.joinCode.value = normalized;
    if (caret != null) {
      try {
        const nextCaret = Math.min(caret, refs.joinCode.value.length);
        refs.joinCode.setSelectionRange(nextCaret, nextCaret);
      } catch {
        // Some mobile browsers disallow setSelectionRange during input; ignore.
      }
    }
  }
  updateJoinCodeValidity(hasInvalidCharacters);
  refreshJoinFormState();
}
window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", (event) => {
  // Respect explicit user choice; only follow the OS when the user has not picked.
  if (safeLocalStorage.get(STORAGE_KEYS.theme)) return;
  applyTheme(event.matches ? "dark" : "light");
  drawBoard();
});

let helpPreviousFocus = null;

function focusableWithin(modalEl) {
  if (!modalEl) return [];
  return [...modalEl.querySelectorAll("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])")].filter(
    (node) => !node.hasAttribute("disabled") && node.offsetParent !== null
  );
}

function focusableWithinHelp() {
  return focusableWithin(refs.helpModal);
}

function setBackgroundInert(inert, modalEl = refs.helpModal) {
  // Mark non-modal siblings of <body> as inert so screen readers and Tab skip them. Only
  // one modal is ever open at a time, so skipping the open modal + live regions is enough.
  for (const child of document.body.children) {
    if (child === modalEl) continue;
    if (child.id === "live-polite" || child.id === "live-assertive") continue;
    if (inert) {
      child.setAttribute("inert", "");
      child.setAttribute("aria-hidden", "true");
    } else {
      child.removeAttribute("inert");
      child.removeAttribute("aria-hidden");
    }
  }
}

function updateHelpShortcutHints() {
  if (!refs.helpShortcutCopy) return;
  if (isSoloContext()) {
    refs.helpShortcutCopy.textContent = t("help.keys.copy.solo");
    return;
  }
  if (!clientState.roomCode) {
    refs.helpShortcutCopy.textContent = t("help.keys.copy.noRoom");
    return;
  }
  refs.helpShortcutCopy.textContent = t("help.keys.copy.room");
}

function openHelpModal() {
  if (!refs.helpModal) return;
  helpPreviousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  updateHelpShortcutHints();
  refs.helpModal.hidden = false;
  document.body.classList.add("help-open");
  // Mirror the dialog's open state on the launcher so screen readers announce the
  // expanded/collapsed transition without duplicating the click event.
  refs.helpBtn?.setAttribute("aria-expanded", "true");
  setBackgroundInert(true);
  refs.helpCloseBtn?.focus();
}

function closeHelpModal() {
  if (!refs.helpModal) return;
  refs.helpModal.hidden = true;
  document.body.classList.remove("help-open");
  refs.helpBtn?.setAttribute("aria-expanded", "false");
  setBackgroundInert(false);
  if (helpPreviousFocus && helpPreviousFocus.isConnected) {
    helpPreviousFocus.focus();
  } else {
    refs.helpBtn?.focus();
  }
}

function openModalElement() {
  // At most one of these is ever visible at a time.
  if (refs.helpModal && !refs.helpModal.hidden) return refs.helpModal;
  if (refs.statsModal && !refs.statsModal.hidden) return refs.statsModal;
  if (refs.replayModal && !refs.replayModal.hidden) return refs.replayModal;
  if (refs.modesModal && !refs.modesModal.hidden) return refs.modesModal;
  return null;
}

function trapHelpFocus(event) {
  if (event.key !== "Tab") return;
  const modalEl = openModalElement();
  if (!modalEl) return;
  const focusables = focusableWithin(modalEl);
  if (focusables.length === 0) {
    event.preventDefault();
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (event.shiftKey) {
    if (active === first || !modalEl.contains(active)) {
      event.preventDefault();
      last.focus();
    }
    return;
  }
  if (active === last || !modalEl.contains(active)) {
    event.preventDefault();
    first.focus();
  }
}

let statsPreviousFocus = null;

function openStatsModal() {
  if (!refs.statsModal) return;
  statsPreviousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  renderStatsModal();
  refs.statsModal.hidden = false;
  document.body.classList.add("help-open");
  refs.statsBtn?.setAttribute("aria-expanded", "true");
  setBackgroundInert(true, refs.statsModal);
  refs.statsCloseBtn?.focus();
}

function closeStatsModal() {
  if (!refs.statsModal) return;
  refs.statsModal.hidden = true;
  document.body.classList.remove("help-open");
  refs.statsBtn?.setAttribute("aria-expanded", "false");
  setBackgroundInert(false, refs.statsModal);
  if (statsPreviousFocus && statsPreviousFocus.isConnected) {
    statsPreviousFocus.focus();
  } else {
    refs.statsBtn?.focus();
  }
}

function statsDifficultyLabel(key) {
  const mapped = { easy: "statsDiff.easy", smart: "statsDiff.smart", aggressive: "statsDiff.aggressive", master: "statsDiff.master", grandmaster: "statsDiff.grandmaster", legend: "statsDiff.legend" }[key];
  return mapped ? t(mapped) : key;
}

// --- solo modes / puzzle picker --------------------------------------------------------

// Fixed bot tiers for the streak/time modes (documented, deterministic). SMART is the fair,
// reproducible baseline the daily challenge also uses.
const BOT_MODE_DEFAULT_SURVIVAL = "smart";
const BOT_MODE_DEFAULT_TIME_ATTACK = "smart";

let modesPreviousFocus = null;

function openModesModal() {
  if (!refs.modesModal) return;
  modesPreviousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  renderModesModal();
  refs.modesModal.hidden = false;
  document.body.classList.add("help-open");
  refs.modesBtn?.setAttribute("aria-expanded", "true");
  setBackgroundInert(true, refs.modesModal);
  refs.modesCloseBtn?.focus();
}

function closeModesModal() {
  if (!refs.modesModal) return;
  refs.modesModal.hidden = true;
  document.body.classList.remove("help-open");
  refs.modesBtn?.setAttribute("aria-expanded", "false");
  setBackgroundInert(false, refs.modesModal);
  if (modesPreviousFocus && modesPreviousFocus.isConnected) {
    modesPreviousFocus.focus();
  } else {
    refs.modesBtn?.focus();
  }
}

// Build the mode + puzzle picker. DOM assembled with createElement + textContent/setAttribute
// only (SAST forbids innerHTML/inline handlers); actions are wired via addEventListener.
function renderModesModal() {
  renderModesModeList();
  renderModesCampaign();
  renderModesPuzzleList();
}

// Render the campaign chapter list. Progress-based unlock: chapter 0 is always open, later chapters
// open only once the previous is cleared (every puzzle solved for 1+ star). Locked chapters are
// non-interactive; unlocked ones jump the picker to the chapter's first unsolved puzzle. DOM built
// with createElement + textContent/setAttribute only (SAST-clean).
function renderModesCampaign() {
  const container = refs.modesCampaignList;
  if (!container) return;
  container.replaceChildren();
  const en = activeLocale() === "en";
  campaignProgressCache = computeCampaignProgress(puzzleProgressCache);
  const summary = document.createElement("p");
  summary.className = "modes-campaign-summary";
  summary.textContent = t("modes.campaignProgress", {
    cleared: String(campaignProgressCache.clearedChapters),
    total: String(campaignProgressCache.totalChapters),
    stars: String(campaignProgressCache.stars),
    max: String(campaignProgressCache.maxStars),
  });
  container.appendChild(summary);
  for (const chapter of campaignProgressCache.chapters) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = `modes-card modes-campaign-card${chapter.cleared ? " cleared" : ""}${chapter.unlocked ? "" : " locked"}`;
    card.disabled = !chapter.unlocked;
    const title = document.createElement("span");
    title.className = "modes-card-title";
    title.textContent = t(`chapter.name.${chapter.packId}`);
    const state = document.createElement("span");
    state.className = "modes-card-desc";
    state.textContent = chapter.cleared
      ? t("modes.campaignChapterCleared")
      : chapter.unlocked
        ? t("modes.campaignChapterUnlocked")
        : t("modes.campaignChapterLocked");
    const stars = document.createElement("span");
    stars.className = "modes-card-best";
    stars.textContent = t("modes.campaignChapterStars", { stars: String(chapter.stars), max: String(chapter.maxStars) });
    card.append(title, state, stars);
    if (chapter.unlocked) {
      card.addEventListener("click", () => startCampaignChapter(chapter.packId));
    }
    container.appendChild(card);
  }
}

// Launch the first not-yet-3-starred puzzle of a campaign chapter (or its first puzzle). Reuses
// the seeded puzzle start path; the finish handler derives campaign progress from puzzle stars.
function startCampaignChapter(packId) {
  const chapter = CAMPAIGN_CHAPTERS.find((entry) => entry.packId === packId);
  if (!chapter) return;
  const targetId = chapter.puzzleIds.find((id) => (puzzleProgressCache[id] || 0) < 3) || chapter.puzzleIds[0];
  if (targetId) startPuzzle(targetId);
}

function renderModesModeList() {
  const container = refs.modesModeList;
  if (!container) return;
  container.replaceChildren();
  const modes = [
    { kind: "gauntlet", title: t("modes.gauntletTitle"), desc: t("modes.gauntletDesc"), best: t("modes.gauntletBest", { cleared: String(modeStatsCache.gauntletBestCleared), total: String(GAUNTLET_TIERS.length) }) },
    { kind: "survival", title: t("modes.survivalTitle"), desc: t("modes.survivalDesc"), best: t("modes.survivalBest", { streak: String(modeStatsCache.survivalBestStreak) }) },
    { kind: "timeAttack", title: t("modes.timeAttackTitle"), desc: t("modes.timeAttackDesc"), best: t("modes.timeAttackBest", { medal: medalLabel(modeStatsCache.timeAttackBestMedal) }) },
    { kind: "puzzleRush", title: t("modes.puzzleRushTitle"), desc: t("modes.puzzleRushDesc"), best: t("modes.puzzleRushBest", { medal: medalLabel(modeStatsCache.puzzleRushBestMedal), stars: String(modeStatsCache.puzzleRushBestStars), max: String(PUZZLE_RUSH_LENGTH * 3) }) },
  ];
  for (const mode of modes) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "modes-card modes-mode-card";
    card.dataset.modeKind = mode.kind;
    const title = document.createElement("span");
    title.className = "modes-card-title";
    title.textContent = mode.title;
    const desc = document.createElement("span");
    desc.className = "modes-card-desc";
    desc.textContent = mode.desc;
    const best = document.createElement("span");
    best.className = "modes-card-best";
    best.textContent = mode.best;
    card.append(title, desc, best);
    card.addEventListener("click", () => startSoloMode(mode.kind));
    container.appendChild(card);
  }
}

function renderModesPuzzleList() {
  const container = refs.modesPuzzleList;
  if (!container) return;
  container.replaceChildren();
  for (const pack of PUZZLE_PACKS) {
    const packWrap = document.createElement("div");
    packWrap.className = "modes-pack";
    const packHead = document.createElement("h4");
    packHead.className = "modes-pack-title";
    packHead.textContent = activeLocale() === "en" ? pack.en : pack.ko;
    const packProgress = document.createElement("span");
    packProgress.className = "modes-pack-progress";
    const solved = pack.puzzles.filter((puzzle) => (puzzleProgressCache[puzzle.id] || 0) >= 1).length;
    packProgress.textContent = t("modes.packProgress", { solved: String(solved), total: String(pack.puzzles.length) });
    packHead.appendChild(packProgress);
    packWrap.appendChild(packHead);
    for (const puzzle of pack.puzzles) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "modes-card modes-puzzle-card";
      const title = document.createElement("span");
      title.className = "modes-card-title";
      title.textContent = t(`puzzle.name.${puzzle.id}`);
      const stars = document.createElement("span");
      stars.className = "modes-card-stars";
      stars.setAttribute("role", "img");
      const earned = puzzleProgressCache[puzzle.id] || 0;
      // Individual star glyphs so earned stars can carry the one-shot reveal animation (decorative;
      // reduced-motion neutralizes it). Built with createElement + textContent (SAST-clean).
      for (let index = 0; index < 3; index += 1) {
        const star = document.createElement("span");
        const isEarned = index < earned;
        star.className = `star${isEarned ? " earned" : ""}`;
        star.setAttribute("aria-hidden", "true");
        star.textContent = isEarned ? "★" : "☆";
        stars.appendChild(star);
      }
      stars.setAttribute("aria-label", t("modes.starsAria", { earned: String(earned) }));
      const par = document.createElement("span");
      par.className = "modes-card-best";
      par.textContent = t("modes.par", { par: String(puzzle.par) });
      card.append(title, stars, par);
      card.addEventListener("click", () => startPuzzle(puzzle.id));
      packWrap.appendChild(card);
    }
    container.appendChild(packWrap);
  }
}

function medalLabel(medal) {
  return t(`modes.medal.${medal || "none"}`);
}

// Start a puzzle: replay seed+setupMoves through the seeded runtime before handing control to the
// player, carrying the puzzle's mode metadata into finish so scoring/progression fire correctly.
function startPuzzle(puzzleId) {
  const puzzle = loadPuzzle(puzzleId);
  if (!puzzle) return;
  closeModesModal();
  activeModeContext = { kind: "puzzle", puzzleId: puzzle.id, packId: puzzle.packId, par: puzzle.par };
  startSoloContent({
    difficulty: puzzle.difficulty,
    seed: puzzle.seed,
    setupMoves: puzzle.setupMoves,
    mode: { kind: "puzzle", puzzleId: puzzle.id, packId: puzzle.packId, par: puzzle.par, setupMoves: puzzle.setupMoves },
    flash: t("modes.puzzleStartFlash", { name: t(`puzzle.name.${puzzle.id}`) }),
  });
}

// Launch one puzzle-rush STAGE (a single puzzle) carrying the run state so finish can advance/chain.
function startRushStage(puzzle, run) {
  activeModeContext = { kind: "puzzleRush", run, puzzleId: puzzle.id };
  startSoloContent({
    difficulty: puzzle.difficulty,
    seed: puzzle.seed,
    setupMoves: puzzle.setupMoves,
    mode: { kind: "puzzleRush", run, puzzleId: puzzle.id, par: puzzle.par, setupMoves: puzzle.setupMoves },
    flash: t("modes.puzzleStartFlash", { name: t(`puzzle.name.${puzzle.id}`) }),
  });
}

function startGauntletStage(run) {
  const stage = currentGauntletStage(run);
  if (!stage) return;
  activeModeContext = { kind: "gauntlet", run, stageIndex: run.stageIndex };
  startSoloContent({
    difficulty: stage.difficulty,
    seed: stage.seed,
    mode: { kind: "gauntlet", run, stageCleared: run.cleared, difficulty: stage.difficulty },
    flash:
      run.stageIndex === 0
        ? t("modes.gauntletStartFlash", { tier: statsDifficultyLabel(stage.difficulty) })
        : t("modes.gauntletNextFlash", { cleared: String(run.cleared), tier: statsDifficultyLabel(stage.difficulty) }),
  });
}

function startSurvivalGame(state) {
  activeModeContext = { kind: "survival", state, gameIndex: state.games };
  startSoloContent({
    difficulty: state.difficulty,
    seed: survivalGameSeed(state, state.games),
    mode: { kind: "survival", state, streak: state.current, difficulty: state.difficulty },
    flash: state.games === 0 ? t("modes.survivalStartFlash") : t("modes.survivalNextFlash", { streak: String(state.current) }),
  });
}

// Start a solo mode (gauntlet stage 1 / survival game 1 / a time-attack game / puzzle-rush run).
// Each is a seeded solo game; the mode's own progress (best cleared / streak / medal) is tracked
// at finish.
function startSoloMode(kind) {
  closeModesModal();
  if (kind === "puzzleRush") {
    const run = buildPuzzleRush(`rush-${Date.now().toString(36)}`);
    const firstId = currentRushPuzzle(run);
    const firstPuzzle = firstId ? loadPuzzle(firstId) : null;
    if (firstPuzzle) {
      announcePolite(t("modes.puzzleRushStartFlash"));
      startRushStage(firstPuzzle, run);
    }
    return;
  }
  if (kind === "gauntlet") {
    startGauntletStage(buildGauntletRun(`gauntlet-${Date.now().toString(36)}`));
  } else if (kind === "survival") {
    startSurvivalGame(createSurvivalState(`survival-${Date.now().toString(36)}`, BOT_MODE_DEFAULT_SURVIVAL));
  } else if (kind === "timeAttack") {
    const seed = `timeattack-${Date.now().toString(36)}`;
    activeModeContext = { kind: "timeAttack", seed };
    startSoloContent({
      difficulty: BOT_MODE_DEFAULT_TIME_ATTACK,
      seed,
      mode: { kind: "timeAttack" },
      flash: t("modes.timeAttackStartFlash"),
    });
  }
}

function buildStatsSummaryItem(term, value) {
  const wrap = document.createElement("div");
  wrap.className = "stats-summary-item";
  const dt = document.createElement("dt");
  dt.textContent = term;
  const dd = document.createElement("dd");
  dd.textContent = value;
  wrap.append(dt, dd);
  return wrap;
}

// Localized month/day label from a dateKey's month and day, e.g. "6월 14일" / "Jun 14".
function formatMonthDayLabel(month, day) {
  return t("stats.date.monthDay", { month: t(`stats.month.${Number(month)}`), d: Number(day) });
}

// Human-friendly label for a Sunday-start week, e.g. "6월 14일 ~ 6월 20일".
function formatWeekRangeLabel(startKey, endKey) {
  const [, sMonth, sDay] = startKey.split("-");
  const [, eMonth, eDay] = endKey.split("-");
  return t("stats.weekly.range", { start: formatMonthDayLabel(sMonth, sDay), end: formatMonthDayLabel(eMonth, eDay) });
}

// Day counts ("3일" / "3 days"); Korean has no plural, English picks the singular for 1.
function formatDayCount(n) {
  return t(Number(n) === 1 ? "stats.unit.day" : "stats.unit.days", { n });
}

// Match counts ("3경기" / "3 games"), same singular rule as formatDayCount.
function formatGameCount(n) {
  return t(Number(n) === 1 ? "history.value.game" : "history.value.games", { n });
}

// Renders the PERSONAL weekly leaderboard — a ranking of the player's own daily-challenge
// weeks against each other, entirely from localStorage. DOM built with createElement +
// textContent only (SAST forbids innerHTML/inline handlers).
function renderWeeklyLeaderboard(todayKey) {
  const view = buildWeeklyLeaderboardView(dailyResultsCache, todayKey, 8);
  if (refs.statsWeeklyList) {
    // Only weeks the player actually played appear as ranked rows, ordered by rank.
    const rows = view.rows.filter((row) => row.played > 0).sort((a, b) => a.rank - b.rank);
    const items = rows.map((row) => {
      const item = document.createElement("li");
      item.className = `stats-weekly-row${row.isCurrentWeek ? " current" : ""}${row.isPersonalBest ? " best" : ""}`;

      const rank = document.createElement("span");
      rank.className = "stats-weekly-rank";
      rank.textContent = `#${row.rank}`;

      const info = document.createElement("span");
      info.className = "stats-weekly-info";
      const range = document.createElement("span");
      range.className = "stats-weekly-range";
      range.textContent = formatWeekRangeLabel(row.startKey, row.endKey);
      const tags = document.createElement("span");
      tags.className = "stats-weekly-tags";
      const tagParts = [];
      if (row.isCurrentWeek) tagParts.push(t("stats.weekly.tagCurrent"));
      if (row.isPersonalBest) tagParts.push(t("stats.weekly.tagBest"));
      tags.textContent = tagParts.join(" · ");
      info.append(range, tags);

      const record = document.createElement("span");
      record.className = "stats-weekly-record";
      const bits = [t("stats.unit.record", { wins: row.wins, losses: row.losses }), t("stats.weekly.points", { n: row.points })];
      if (row.weekStreak > 1) bits.push(t("stats.weekly.streak", { n: row.weekStreak }));
      if (row.wins > 0 && row.bestDurationMs > 0) bits.push(`⏱️${formatShareDuration(row.bestDurationMs)}`);
      record.textContent = bits.join(" · ");

      item.append(rank, info, record);
      const streakText = row.weekStreak > 1 ? t("stats.weekly.rowStreak", { n: row.weekStreak }) : "";
      item.setAttribute(
        "aria-label",
        t("stats.weekly.rowAria", {
          rank: row.rank,
          range: formatWeekRangeLabel(row.startKey, row.endKey),
          current: row.isCurrentWeek ? t("stats.weekly.rowCurrent") : "",
          best: row.isPersonalBest ? t("stats.weekly.rowBest") : "",
          wins: row.wins,
          losses: row.losses,
          points: row.points,
          streak: streakText,
        })
      );
      return item;
    });
    refs.statsWeeklyList.replaceChildren(...items);
  }
  if (refs.statsWeeklySrSummary) {
    refs.statsWeeklySrSummary.textContent = view.hasHistory
      ? t("stats.weekly.srSummary", { n: view.playedWeeks })
      : t("stats.weekly.srEmpty");
  }
  if (refs.statsWeeklyShareBtn) {
    refs.statsWeeklyShareBtn.disabled = !view.hasHistory;
  }
}

async function shareWeeklyResult() {
  const todayKey = dailyDateKey();
  const view = buildWeeklyLeaderboardView(dailyResultsCache, todayKey, 8);
  const currentRow = view.rows.find((row) => row.isCurrentWeek);
  if (!currentRow || currentRow.played === 0) {
    setFlashMessage(t("stats.weekly.shareUnavailable"));
    return;
  }
  const text = composeWeeklyShareText({
    weekKey: currentRow.weekKey,
    wins: currentRow.wins,
    played: currentRow.played,
    weekStreak: currentRow.weekStreak,
    bestDurationMs: currentRow.bestDurationMs,
    // ?mode=daily lands recipients straight in the same daily-challenge flow.
    url: `${PAGES_PUBLIC_URL}?mode=daily`,
  });
  // Mirrored for ui-regression: clipboard-read is denied by Permissions-Policy, so tests
  // verify the composed text here instead of reading it back.
  window.__sequenceLastWeeklyShareText = text;
  const copied = await writeToClipboard(text);
  setFlashMessage(
    copied
      ? t("stats.weekly.shareCopied")
      : t("share.copyFailed")
  );
}

function renderStatsModal() {
  const todayKey = dailyDateKey();
  const summary = buildStatsSummary(dailyResultsCache, soloStatsCache, todayKey);
  const hasAnyHistory = summary.daily.played > 0 || summary.solo.games > 0;

  if (refs.statsSummaryGrid) {
    const items = [
      buildStatsSummaryItem(t("stats.summary.currentStreak"), formatDayCount(summary.daily.streak.current)),
      buildStatsSummaryItem(t("stats.summary.bestStreak"), formatDayCount(summary.daily.streak.best)),
      buildStatsSummaryItem(t("stats.summary.dailyPlayed"), formatDayCount(summary.daily.played)),
      buildStatsSummaryItem(t("stats.summary.dailyWinRate"), summary.daily.played ? `${summary.daily.winRate}%` : "—"),
      buildStatsSummaryItem(
        t("stats.summary.soloRecord"),
        summary.solo.games ? t("stats.unit.record", { wins: summary.solo.wins, losses: summary.solo.games - summary.solo.wins }) : "—"
      ),
    ];
    const difficultyParts = Object.entries(summary.solo.byDifficulty)
      .filter(([, record]) => record.games > 0)
      .map(([key, record]) => `${statsDifficultyLabel(key)} ${record.wins}/${record.games}`);
    if (difficultyParts.length > 0) {
      items.push(buildStatsSummaryItem(t("stats.summary.byDifficulty"), difficultyParts.join(" · ")));
    }
    refs.statsSummaryGrid.replaceChildren(...items);
  }

  const calendar = buildDailyCalendar(dailyResultsCache, todayKey, 12);
  if (refs.statsCalendarGrid) {
    refs.statsCalendarGrid.style.setProperty("--stats-weeks", String(calendar.columns.length));
    const cells = [];
    for (const column of calendar.columns) {
      for (const day of column.days) {
        const cell = document.createElement("span");
        cell.className = `stats-cell ${day.status}${day.isToday ? " today" : ""}`;
        const [, month, dayOfMonth] = day.dateKey.split("-");
        const statusLabel =
          day.status === "won"
            ? t("stats.calendar.won")
            : day.status === "lost"
              ? t("stats.calendar.lost")
              : day.status === "future"
                ? ""
                : t("stats.calendar.none");
        cell.setAttribute(
          "aria-label",
          `${formatMonthDayLabel(month, dayOfMonth)}${day.isToday ? t("stats.calendar.today") : ""}${statusLabel ? `: ${statusLabel}` : ""}`
        );
        cell.title = cell.getAttribute("aria-label");
        cells.push(cell);
      }
    }
    refs.statsCalendarGrid.replaceChildren(...cells);
    refs.statsCalendarGrid.setAttribute(
      "aria-label",
      t("stats.calendar.gridAria", { current: summary.daily.streak.current, best: summary.daily.streak.best })
    );
  }
  if (refs.statsCalendarMonths) {
    const labels = calendar.monthLabels.map(({ columnIndex, month }) => {
      const span = document.createElement("span");
      span.className = "stats-month-label";
      span.style.gridColumnStart = String(columnIndex + 1);
      span.textContent = t(`stats.month.${Number(month)}`);
      return span;
    });
    refs.statsCalendarMonths.style.setProperty("--stats-weeks", String(calendar.columns.length));
    refs.statsCalendarMonths.replaceChildren(...labels);
  }

  renderStatsMetaSection();
  renderWeeklyLeaderboard(todayKey);
  renderProgressionSection();

  if (refs.statsEmpty) {
    refs.statsEmpty.hidden = hasAnyHistory;
  }
  const calendarSection = refs.statsModal?.querySelector(".stats-calendar-section");
  if (calendarSection) {
    calendarSection.hidden = summary.daily.played === 0;
  }
  const weeklySection = refs.statsModal?.querySelector(".stats-weekly-section");
  if (weeklySection) {
    weeklySection.hidden = summary.daily.played === 0;
  }
  if (refs.statsSrSummary) {
    refs.statsSrSummary.textContent = hasAnyHistory
      ? t("stats.srSummary", {
          played: summary.daily.played,
          wins: summary.daily.wins,
          current: summary.daily.streak.current,
          best: summary.daily.streak.best,
          soloWins: summary.solo.wins,
          soloLosses: summary.solo.games - summary.solo.wins,
        })
      : t("stats.srEmpty");
  }
}

// Localized cosmetic label (falls back to the catalog ko text if the i18n key is absent).
function cosmeticLabel(id) {
  return t(`cosmetic.${id}`);
}

// Renders the progression section of the stats modal: an overview (level/rating/xp-to-next +
// win-loss), grouped unlocked/locked achievements, and a per-category cosmetic picker. All DOM is
// built with createElement + textContent/setAttribute (SAST-clean). Cosmetics are visual-only:
// selecting one only writes progressionCache.cosmetic + re-applies chip/board/title styling.
function renderProgressionSection() {
  const view = buildProgressionView(progressionCache);

  if (refs.statsProgressionOverview) {
    const items = [
      buildStatsSummaryItem(t("progression.level"), `Lv.${view.level}`),
      buildStatsSummaryItem(t("progression.rating"), String(view.rating)),
      buildStatsSummaryItem(t("progression.xpToNext"), `${view.xpToNext} XP`),
      buildStatsSummaryItem(
        t("progression.record"),
        view.games ? `${view.wins}${t("progression.wins")} ${view.losses}${t("progression.losses")}` : "—"
      ),
      buildStatsSummaryItem(
        t("progression.achievementsCount"),
        `${view.unlockedCount} / ${view.totalAchievements}`
      ),
    ];
    const overview = document.createElement("dl");
    overview.className = "stats-summary-grid progression-overview-grid";
    overview.replaceChildren(...items);
    const bar = document.createElement("div");
    bar.className = "progression-xp-bar";
    bar.setAttribute("role", "progressbar");
    bar.setAttribute("aria-valuemin", "0");
    bar.setAttribute("aria-valuemax", "100");
    bar.setAttribute("aria-valuenow", String(view.levelProgress));
    bar.setAttribute("aria-label", t("progression.xpBarAria", { level: String(view.level) }));
    const fill = document.createElement("div");
    fill.className = "progression-xp-fill";
    fill.style.width = `${view.levelProgress}%`;
    bar.appendChild(fill);
    refs.statsProgressionOverview.replaceChildren(overview, bar);
  }

  if (refs.statsProgressionAchievements) {
    const list = document.createElement("ul");
    list.className = "progression-achievement-list";
    // Unlocked first, then locked — matches the "earned" emphasis players expect.
    for (const achievement of [...view.unlockedAchievements, ...view.lockedAchievements]) {
      const li = document.createElement("li");
      li.className = `progression-achievement${achievement.unlocked ? " unlocked" : " locked"}`;
      const icon = document.createElement("span");
      icon.className = "progression-achievement-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = achievement.unlocked ? "🏅" : "🔒";
      const label = document.createElement("span");
      label.className = "progression-achievement-label";
      label.textContent = t(`achievement.${achievement.id}`);
      li.append(icon, label);
      li.setAttribute(
        "aria-label",
        `${label.textContent}: ${achievement.unlocked ? t("progression.unlocked") : t("progression.locked")}`
      );
      list.appendChild(li);
    }
    refs.statsProgressionAchievements.replaceChildren(list);
  }

  if (refs.statsProgressionCosmetics) {
    const groups = [];
    for (const category of ["chipStyle", "boardTheme", "title"]) {
      const group = document.createElement("div");
      group.className = "progression-cosmetic-group";
      const heading = document.createElement("h5");
      heading.className = "progression-cosmetic-heading";
      heading.textContent = t(`progression.cosmetic.${category}`);
      group.appendChild(heading);
      const options = document.createElement("div");
      options.className = "progression-cosmetic-options";
      for (const cosmetic of view.cosmetics.filter((c) => c.category === category)) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = `progression-cosmetic-option${cosmetic.selected ? " selected" : ""}${cosmetic.owned ? "" : " locked"}`;
        button.textContent = cosmeticLabel(cosmetic.id);
        button.disabled = !cosmetic.owned;
        button.setAttribute("aria-pressed", cosmetic.selected ? "true" : "false");
        if (!cosmetic.owned) {
          button.title = t("progression.cosmeticLocked");
          button.setAttribute("aria-label", `${button.textContent}: ${t("progression.locked")}`);
        }
        button.addEventListener("click", () => selectCosmetic(category, cosmetic.id));
        options.appendChild(button);
      }
      group.appendChild(options);
      groups.push(group);
    }
    refs.statsProgressionCosmetics.replaceChildren(...groups);
  }
}

// Applies a cosmetic selection: persists the choice (visual-only, no gameplay effect) and
// re-renders the modal + board so the new chip/board/title styling takes effect.
function selectCosmetic(category, cosmeticId) {
  const owned = COSMETICS.some((c) => c.id === cosmeticId && c.category === category);
  if (!owned) return;
  const nextCosmetic = { ...progressionCache.cosmetic, [category]: cosmeticId };
  progressionCache = normalizeProgression({ ...progressionCache, cosmetic: nextCosmetic });
  safeLocalStorage.set(STORAGE_KEYS.progression, JSON.stringify(progressionCache));
  applyCosmeticSelection();
  renderProgressionSection();
  playSound("tap");
}

// Applies the currently-selected cosmetics to the document as data attributes. Board render +
// styles.css key off these (visual-only). Defensive: only ever sets string identifiers.
function applyCosmeticSelection() {
  const selection = progressionCache.cosmetic || {};
  const root = document.documentElement;
  if (selection.chipStyle) root.setAttribute("data-chip-style", selection.chipStyle);
  if (selection.boardTheme) root.setAttribute("data-board-theme", selection.boardTheme);
  if (selection.title) root.setAttribute("data-player-title", selection.title);
}

async function shareProgressionResult() {
  const text = composeProgressionShareText({
    level: progressionCache.level,
    rating: progressionCache.rating,
    wins: progressionCache.wins,
    games: progressionCache.games,
    url: PAGES_PUBLIC_URL,
  });
  window.__sequenceLastProgressionShareText = text;
  const copied = await writeToClipboard(text);
  setFlashMessage(copied ? t("progression.shareCopied") : t("share.shareFailed"));
  if (copied) {
    playSound("tap");
  }
  render();
}

// --- Home meta-layer (player card) -----------------------------------------------------

// Build the pure home meta-view from the current localStorage caches + today's key. The pure
// builder in client/stats-view.js does all the work; this just injects the live caches + clock so
// the model stays deterministic/testable while the UI reads the real player state.
function currentHomeMetaView() {
  const todayKey = dailyDateKey();
  return buildHomeMetaView({
    progression: progressionCache,
    dailyStreak: computeDailyStreak(dailyResultsCache, todayKey),
    weekly: dailyResultsCache,
    puzzleProgress: puzzleProgressCache,
    modeStats: modeStatsCache,
    now: todayKey,
  });
}

// Localized rank title for the active locale (ko catalog is the source; en via i18n key).
function rankTitleLabel(rankTitle) {
  if (!rankTitle) return "";
  const key = `meta.rank.${rankTitle.id}`;
  const label = t(key);
  return label === key ? (activeLocale() === "en" ? rankTitle.en : rankTitle.ko) : label;
}

// Localized name for an achievement/cosmetic catalog id, falling back to the model's ko/en text.
function metaEntryLabel(prefix, entry) {
  if (!entry) return "";
  const key = `${prefix}.${entry.id}`;
  const label = t(key);
  return label === key ? (activeLocale() === "en" ? entry.en : entry.ko) : label;
}

// Localized today's-goal label. The pure model already carries ko/en, but we route reach-level
// through the interpolated i18n key so the level number is localized consistently.
function metaGoalLabel(goal) {
  if (goal.id.startsWith("reach-level")) {
    return t("meta.goal.reach-level", { level: String(goal.target ?? goal.id.split("-").pop()) });
  }
  const key = `meta.goal.${goal.id}`;
  const label = t(key);
  return label === key ? (activeLocale() === "en" ? goal.en : goal.ko) : label;
}

// Render the compact home player card. DOM built with createElement + textContent/setAttribute
// only (SAST-clean). Hidden until the player has any progression/daily footprint so a brand-new
// visitor still sees the clean gateway first.
function renderHomeMetaCard() {
  if (!refs.homeMetaCard) return;
  const view = currentHomeMetaView();
  const hasFootprint = view.games > 0 || view.dailyStreak.best > 0 || view.solvedPuzzles > 0;
  refs.homeMetaCard.hidden = !hasFootprint;
  if (refs.homeMetaEmpty) {
    // Empty state for brand-new players: explains what will appear here instead of a blank rail.
    refs.homeMetaEmpty.hidden = hasFootprint;
  }
  if (!hasFootprint) return;

  if (refs.homeMetaRank) {
    refs.homeMetaRank.textContent = `${rankTitleLabel(view.rankTitle)} · Lv.${view.level}`;
  }
  if (refs.homeMetaStats) {
    const items = [
      buildStatsSummaryItem(t("meta.rating"), String(view.rating)),
      buildStatsSummaryItem(
        t("meta.dailyStreak"),
        t("meta.dailyStreakValue", { current: String(view.dailyStreak.current), best: String(view.dailyStreak.best) })
      ),
      buildStatsSummaryItem(
        t("meta.thisWeek"),
        view.thisWeek.played > 0
          ? t("meta.thisWeekValue", { wins: String(view.thisWeek.wins), rank: String(view.thisWeek.rank) })
          : t("meta.thisWeekEmpty")
      ),
      buildStatsSummaryItem(
        t("meta.achievementsCount", { unlocked: String(view.unlockedCount), total: String(view.totalAchievements) }),
        t("meta.puzzlesCount", { solved: String(view.solvedPuzzles), total: String(view.totalPuzzles) })
      ),
    ];
    const grid = document.createElement("dl");
    grid.className = "stats-summary-grid home-meta-grid";
    grid.replaceChildren(...items);
    refs.homeMetaStats.replaceChildren(grid);
  }
  if (refs.homeMetaXp && refs.homeMetaXpFill) {
    refs.homeMetaXp.setAttribute("aria-valuenow", String(view.levelProgress));
    refs.homeMetaXp.setAttribute("aria-label", t("progression.xpBarAria", { level: String(view.level) }));
    refs.homeMetaXpFill.style.width = `${view.levelProgress}%`;
  }
  if (refs.homeMetaGoalsList) {
    const items = view.goals.map((goal) => {
      const li = document.createElement("li");
      li.className = `home-meta-goal${goal.done ? " done" : ""}`;
      const icon = document.createElement("span");
      icon.className = "home-meta-goal-icon";
      icon.setAttribute("aria-hidden", "true");
      // SVG check (font-independent) for done goals; an empty CSS ring marks open ones.
      const check = goal.done ? createIcon("check", { size: 14 }) : null;
      if (check) icon.appendChild(check);
      const label = document.createElement("span");
      label.className = "home-meta-goal-label";
      label.textContent = metaGoalLabel(goal);
      li.append(icon, label);
      li.setAttribute("aria-label", `${label.textContent}: ${goal.done ? t("meta.goalDone") : t("meta.goalTodo")}`);
      return li;
    });
    refs.homeMetaGoalsList.replaceChildren(...items);
  }
}

// Render the fuller meta section inside the stats modal: an overview (level/rank/rating/streak/
// this-week) plus a "next goals" block (next achievements in progress + next unlock). SAST-clean.
function renderStatsMetaSection() {
  const view = currentHomeMetaView();
  if (refs.statsMetaOverview) {
    const items = [
      buildStatsSummaryItem(t("meta.rank"), rankTitleLabel(view.rankTitle)),
      buildStatsSummaryItem(t("meta.level"), `Lv.${view.level}`),
      buildStatsSummaryItem(t("meta.rating"), String(view.rating)),
      buildStatsSummaryItem(
        t("meta.dailyStreak"),
        t("meta.dailyStreakValue", { current: String(view.dailyStreak.current), best: String(view.dailyStreak.best) })
      ),
      buildStatsSummaryItem(
        t("meta.thisWeek"),
        view.thisWeek.played > 0
          ? t("meta.thisWeekValue", { wins: String(view.thisWeek.wins), rank: String(view.thisWeek.rank) })
          : t("meta.thisWeekEmpty")
      ),
    ];
    const grid = document.createElement("dl");
    grid.className = "stats-summary-grid";
    grid.replaceChildren(...items);
    refs.statsMetaOverview.replaceChildren(grid);
  }
  if (refs.statsMetaNext) {
    const wrap = document.createElement("div");
    wrap.className = "stats-meta-next-grid";
    if (view.nextAchievements.length > 0) {
      const item = document.createElement("div");
      item.className = "stats-meta-next-item";
      const label = document.createElement("span");
      label.className = "stats-meta-next-label";
      label.textContent = t("meta.nextAchievement");
      const value = document.createElement("span");
      value.className = "stats-meta-next-value";
      value.textContent = view.nextAchievements.map((a) => metaEntryLabel("achievement", a)).join(" · ");
      item.append(label, value);
      wrap.appendChild(item);
    }
    const unlockItem = document.createElement("div");
    unlockItem.className = "stats-meta-next-item";
    const unlockLabel = document.createElement("span");
    unlockLabel.className = "stats-meta-next-label";
    unlockLabel.textContent = t("meta.nextUnlock");
    const unlockValue = document.createElement("span");
    unlockValue.className = "stats-meta-next-value";
    unlockValue.textContent = view.nextUnlock ? metaEntryLabel("cosmetic", view.nextUnlock) : t("meta.nextUnlockNone");
    unlockItem.append(unlockLabel, unlockValue);
    wrap.appendChild(unlockItem);
    refs.statsMetaNext.replaceChildren(wrap);
  }
}

// Combined profile share: level + rank title + rating + daily streak + achievement count as ko/en
// text (ko composed by the pure formatMetaProfileShareText; en via i18n). Mirrors shareProgression.
async function shareMetaProfile() {
  const view = currentHomeMetaView();
  const text = composeMetaProfileShareText({
    level: view.level,
    rating: view.rating,
    rankTitleKo: activeLocale() === "en" ? view.rankTitle.en : view.rankTitle.ko,
    dailyStreakCurrent: view.dailyStreak.current,
    achievementsUnlocked: view.unlockedCount,
    achievementsTotal: view.totalAchievements,
    url: PAGES_PUBLIC_URL,
  });
  window.__sequenceLastMetaShareText = text;
  const copied = await writeToClipboard(text);
  setFlashMessage(copied ? t("meta.shareCopied") : t("share.shareFailed"));
  if (copied) {
    playSound("tap");
  }
  render();
}

refs.helpBtn?.addEventListener("click", openHelpModal);
refs.helpCloseBtn?.addEventListener("click", closeHelpModal);
refs.statsBtn?.addEventListener("click", openStatsModal);
refs.statsCloseBtn?.addEventListener("click", closeStatsModal);
refs.soloStatsStrip?.addEventListener("click", openStatsModal);
refs.statsModal?.addEventListener("click", (event) => {
  if (event.target instanceof HTMLElement && event.target.dataset.statsDismiss != null) {
    closeStatsModal();
  }
});
refs.modesBtn?.addEventListener("click", openModesModal);
refs.modesCloseBtn?.addEventListener("click", closeModesModal);
refs.modesModal?.addEventListener("click", (event) => {
  if (event.target instanceof HTMLElement && event.target.dataset.modesDismiss != null) {
    closeModesModal();
  }
});
refs.statsEmptyDailyBtn?.addEventListener("click", () => {
  closeStatsModal();
  startOfflineSolo({ daily: true });
});
refs.statsWeeklyShareBtn?.addEventListener("click", shareWeeklyResult);
refs.statsProgressionShareBtn?.addEventListener("click", shareProgressionResult);
refs.statsMetaShareBtn?.addEventListener("click", shareMetaProfile);
refs.homeMetaShareBtn?.addEventListener("click", shareMetaProfile);
refs.homeMetaStatsBtn?.addEventListener("click", openStatsModal);
applyCosmeticSelection();

// --- Replay system UI ----------------------------------------------------------------
//
// Client-only, offline: the whole replay + analysis controller slice lives in
// client/replay-controller.js (Phase-6 module split). It is wired here through its single
// bindReplayControllerContext() binding point — mirrors the board-paint / board-render /
// net-client precedent. All peer callbacks / refs / constants / pure imports it needs are
// injected once; the two module-scope vars it shares with app.js (storedReplaysCache set by
// the initial load + reassigned in save/delete, and pendingReplayToSave set by the finish
// hook + read in renderStatus) are threaded via getter/setter callbacks so both sides always
// observe the same value. wireReplayControllerEvents() registers the replay-modal listeners
// once, right after the bind.
bindReplayControllerContext({
  refs,
  render,
  setFlashMessage,
  announcePolite,
  playSound,
  writeToClipboard,
  statsDifficultyLabel,
  setBackgroundInert,
  t,
  BOARD_SIZE,
  MAX_STORED_REPLAYS,
  STORAGE_KEYS,
  safeLocalStorage,
  validateReplayRecord,
  replayGame,
  analyzeReplayAsync: botWorker.analyzeReplay,
  encodeReplayString,
  decodeReplayString,
  getStoredReplays: () => storedReplaysCache,
  setStoredReplays: (next) => {
    storedReplaysCache = next;
  },
  getPendingReplay: () => pendingReplayToSave,
  markPendingReplaySaved: () => {
    pendingReplaySaved = true;
  },
});
wireReplayControllerEvents();

function shouldShowWelcome() {
  if (!refs.welcomeCard) return false;
  if (safeLocalStorage.get(STORAGE_KEYS.welcomed) === "true") return false;
  if (clientState.localMode) return false;
  if (clientState.roomCode) return false;
  const params = new URLSearchParams(window.location.search);
  if (params.get("room")) return false;
  return true;
}

function getWelcomeRejoinRoomCode() {
  if (isOfflineOnlyRuntime()) {
    return "";
  }
  if (clientState.roomCode) {
    return "";
  }
  const inviteRoomCode = sanitizeRoomCodeCandidate(new URLSearchParams(window.location.search).get("room") || "");
  if (inviteRoomCode) {
    return "";
  }
  return normalizedPersistedRoomCode;
}

function normalizeJoinCodeInput(value = "") {
  return normalizeRoomCodeDraft(value);
}

function extractJoinCodeFromText(value = "") {
  const raw = String(value || "").trim();
  if (!raw) return "";

  const direct = sanitizeRoomCodeCandidate(raw);
  if (direct) return direct;

  try {
    const pastedUrl = new URL(raw);
    const fromQuery = sanitizeRoomCodeCandidate(pastedUrl.searchParams.get("room") || "");
    if (fromQuery) return fromQuery;
  } catch {
    // Not a URL-like string; continue with token fallback.
  }

  const match = raw.match(/[A-Za-z0-9]{4,6}/gi)?.at(0);
  return match ? sanitizeRoomCodeCandidate(match) : "";
}

async function handleJoinCodePaste() {
  if (!refs.joinCode) return;
  if (!navigator.clipboard || typeof navigator.clipboard.readText !== "function") {
    setFlashMessage(t("join.paste.unsupported"));
    return;
  }

  let pasted = "";
  try {
    pasted = await navigator.clipboard.readText();
  } catch {
    setFlashMessage(t("join.paste.denied"));
    return;
  }

  const next = extractJoinCodeFromText(pasted);
  if (!next) {
    setFlashMessage(t("join.paste.invalid"));
    return;
  }
  refs.joinCode.value = next;
  handleJoinCodeInput();
  setFlashMessage(t("join.paste.done", { code: next }));
  if (typeof refs.joinCode.focus === "function") {
    refs.joinCode.focus();
  }
  if (typeof refs.joinCode.setSelectionRange === "function") {
    refs.joinCode.setSelectionRange(0, refs.joinCode.value.length);
  }
}

function handleJoinCodePasteFromClipboard(event) {
  const text = event.clipboardData?.getData?.("text");
  if (!text || !refs.joinCode) return;
  const next = extractJoinCodeFromText(text);
  if (!next) return;
  event.preventDefault();
  refs.joinCode.value = next;
  handleJoinCodeInput();
  setFlashMessage(t("join.paste.done", { code: next }));
  if (typeof refs.joinCode.focus === "function") {
    refs.joinCode.focus();
  }
  if (typeof refs.joinCode.setSelectionRange === "function") {
    refs.joinCode.setSelectionRange(0, refs.joinCode.value.length);
  }
}

function dismissWelcome() {
  if (!refs.welcomeCard) return;
  refs.welcomeCard.hidden = true;
  safeLocalStorage.set(STORAGE_KEYS.welcomed, "true");
  focusGatewayPrimaryInput();
}

function focusGatewayPrimaryInput() {
  const focusTarget = refs.createName && refs.createName.offsetParent != null ? refs.createName : refs.joinName;
  if (!focusTarget) {
    return;
  }
  focusTarget.focus();
  if (typeof focusTarget.setSelectionRange === "function") {
    focusTarget.setSelectionRange(0, focusTarget.value.length);
  }
  // #create-name lives in the home hero (associated with #create-form via form=); scroll the
  // field's own card into view rather than the (secondary) room form.
  const formTarget = focusTarget.closest(".home-hero, form");
  if (formTarget && typeof formTarget.scrollIntoView === "function") {
    formTarget.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

function maybeShowWelcome() {
  if (!refs.welcomeCard) return;
  const shouldShow = shouldShowWelcome();
  refs.welcomeCard.hidden = !shouldShow;
}

function updateWelcomeCreateLabel() {
  if (!refs.welcomeCreateBtn) return;
  (refs.welcomeCreateLabel || refs.welcomeCreateBtn).textContent = t("welcome.soloPlay");
  if (refs.homeDifficultySelect) {
    const mode = clientState.botDifficulty || "smart";
    if (refs.homeDifficultySelect.value !== mode) refs.homeDifficultySelect.value = mode;
  }
}

function updateWelcomeModePanel() {
  if (!refs.welcomeModeBanner || !refs.welcomeModeSteps) return;
  const isStatic = isOfflineOnlyRuntime();
  refs.welcomeModeBanner.textContent = isStatic
    ? t("welcome.banner.static")
    : t("welcome.banner.live");
  const stepA = isStatic ? t("welcome.step.enterName") : t("welcome.step.createRoom");
  const stepB = isStatic ? t("welcome.step.soloOrDaily") : t("welcome.step.invite");
  refs.welcomeModeSteps.replaceChildren(
    ...[stepA, stepB, t("welcome.step.checkHelp")].map((text, index) => {
      const node = document.createElement("li");
      node.textContent = t("welcome.step", { n: index + 1, step: text });
      return node;
    })
  );
  if (refs.gatewayModeHint) {
    refs.gatewayModeHint.textContent = isStatic
      ? t("gateway.modeHint.static")
      : t("gateway.modeHint.live");
  }
  if (refs.welcomeRejoinBtn) {
    const rejoinCode = getWelcomeRejoinRoomCode();
    refs.welcomeRejoinBtn.hidden = !rejoinCode;
    refs.welcomeRejoinBtn.textContent = rejoinCode
      ? t("welcome.rejoinCode", { code: rejoinCode })
      : t("welcome.rejoin");
  }
}

refs.welcomeDismissBtn?.addEventListener("click", dismissWelcome);
// The home hero's ONE primary action is solo play on every host (design system P2); rooms
// live in the secondary "친구와 플레이" section (#create-form / #join-form).
refs.welcomeCreateBtn?.addEventListener("click", () => startOfflineSolo());
refs.homeDifficultySelect?.addEventListener("change", () => {
  // Pre-game only: the next solo game reads clientState.botDifficulty at start. Inside a room
  // the host-settings control (server-authoritative) owns difficulty.
  if (clientState.roomCode) return;
  clientState.botDifficulty = normalizeBotDifficulty(refs.homeDifficultySelect.value);
  saveSessionMeta();
  playSound("tap");
  render();
});
refs.welcomeRejoinBtn?.addEventListener("click", () => {
  const rejoinCode = getWelcomeRejoinRoomCode();
  if (!rejoinCode || isOfflineOnlyRuntime()) {
    setFlashMessage(t("welcome.rejoinStaticOnly"));
    render();
    return;
  }
  if (!clientState.socketReady) {
    setFlashMessage(t("conn.lostReconnecting"));
    render();
    return;
  }
  if (refs.joinCode) {
    refs.joinCode.value = rejoinCode;
  }
  const fallbackName =
    sanitizePlayerName(safeLocalStorage.get(STORAGE_KEYS.name) || clientState.lastName || "") ||
    t("player.defaultName");
  if (refs.joinName && !refs.joinName.value) {
    refs.joinName.value = fallbackName;
  }
  handleJoinNameInput();
  handleJoinCodeInput();
  handleJoinRoom({ preventDefault() {} });
});
refs.welcomeHelpBtn?.addEventListener("click", () => {
  dismissWelcome();
  openHelpModal();
});
refs.joinName?.addEventListener("input", () => {
  handleJoinNameInput();
});
refs.joinName?.addEventListener("blur", handleJoinNameInput);
refs.createName?.addEventListener("input", handleCreateNameInput);
refs.createName?.addEventListener("blur", handleCreateNameInput);
refs.joinCode?.addEventListener("input", handleJoinCodeInput);
refs.joinCode?.addEventListener("blur", handleJoinCodeInput);
refs.joinCode?.addEventListener("paste", handleJoinCodePasteFromClipboard);
refs.joinCodePasteBtn?.addEventListener("click", () => {
  void handleJoinCodePaste();
});
refs.joinAsSpectator?.addEventListener("change", (event) => {
  setJoinRolePreference(event.currentTarget?.checked ? "spectator" : "player");
});

handleCreateNameInput();
handleJoinNameInput();
handleJoinCodeInput();

maybeShowWelcome();

refs.helpModal?.addEventListener("click", (event) => {
  if (event.target instanceof HTMLElement && event.target.dataset.helpDismiss != null) {
    closeHelpModal();
  }
});
document.addEventListener("keydown", trapHelpFocus, true);
refs.offlineRetryBtn?.addEventListener("click", forceReconnectNow);
refs.offlineFallbackSoloBtn?.addEventListener("click", () => {
  if (!canFallbackToOfflineSolo()) {
    setFlashMessage(t("banner.offline.fallbackBlocked"));
    return;
  }
  startOfflineSolo();
  hideOfflineBanner();
});
// Direct user opt-in to load the new SW's freshly cached assets. We don't auto-reload because
// it would interrupt an in-progress game; the banner stays visible until the user agrees.
refs.updateReloadBtn?.addEventListener("click", () => {
  hideUpdateBanner();
  window.location.reload();
});

// Browser-level network transitions should reflect in the WS layer immediately instead of waiting for backoff.
window.addEventListener("online", () => {
  if (clientState.localMode || isOfflineOnlyRuntime()) {
    hideOfflineBanner();
    return;
  }
  if (!clientState.socketReady) {
    forceReconnectNow();
  }
});

// 'offline' fires when the OS reports the network is gone. Without this, the user keeps
// staring at "실시간 연결됨" until the WS heartbeat (30s in production) finally catches the
// drop. We both surface an explicit offline state and preempt the socket close event.
window.addEventListener("offline", () => {
  // Solo play and the static host need no network: a "check your internet" banner there
  // could never clear (nothing reconnects) and sat over the board.
  if (clientState.localMode || isOfflineOnlyRuntime()) {
    return;
  }
  clientState.reconnectPaused = false;
  clientState.reconnectDelayMs = 0;
  clearReconnectCountdownTimer();
  refs.connectionIndicator.textContent = t("conn.offlineChecking");
  showOfflineBanner(t("banner.offline.network"), {
    offline: true,
    buttonLabel: t("banner.offline.retry"),
    showOfflineFallback: canFallbackToOfflineSolo(),
  });
  if (clientState.socket && clientState.socket.readyState === WebSocket.OPEN) {
    try {
      clientState.socket.close();
    } catch {
      // ignore
    }
  }
});

// When the user re-focuses a background tab whose WS has gone dormant, reset the exponential backoff and retry now.
document.addEventListener(
  "visibilitychange",
  () => {
    if (document.visibilityState !== "visible") return;
    if (clientState.socketReady) return;
    if (!navigator.onLine) return;
    forceReconnectNow();
  },
  { passive: true }
);

// bfcache restore: when the user navigates away then uses the back button, modern browsers
// can resume the page from disk without re-running module init. Our WebSocket was closed
// during navigation, so we must explicitly reconnect — otherwise the user is stuck on a
// stale "connected" UI that never receives updates. event.persisted=true marks bfcache.
window.addEventListener("pageshow", (event) => {
  if (!event.persisted) return;
  if (clientState.sessionTakenOver) return;
  if (clientState.socketReady) return;
  forceReconnectNow();
});

// Warn before closing the tab mid-game so teammates do not lose a player to an accidental tab dismissal.
window.addEventListener("beforeunload", (event) => {
  const activeGame = clientState.game && clientState.game.phase === "playing" && clientState.yourRole === "player";
  if (!activeGame) return;
  // Modern browsers ignore the custom string and show their own warning; returnValue must be set to trigger it.
  event.preventDefault();
  event.returnValue = "";
});

for (const button of refs.createTeamSizeButtons) {
  button.addEventListener("click", () => {
    const nextSize = normalizeTeamSize(button.dataset.createTeamSize);
    clientState.preferredTeamSize = nextSize;
    if (!clientState.roomCode) {
      clientState.teamSize = nextSize;
      clientState.requiredPlayers = nextSize * 2;
    }
    saveSessionMeta();
    playSound("tap");
    render();
  });
}
for (const button of refs.teamSizeButtons) {
  button.addEventListener("click", () => {
    setRoomSettings({ teamSize: normalizeTeamSize(button.dataset.teamSize) });
  });
}
for (const button of refs.aiModeButtons) {
  button.addEventListener("click", () => setBotDifficulty(button.dataset.aiMode));
}
refs.allowSpectatorsToggle.addEventListener("change", () => {
  setRoomSettings({ allowSpectators: refs.allowSpectatorsToggle.checked });
});
for (const button of refs.rematchModeButtons) {
  button.addEventListener("click", () => setRoomSettings({ rematchMode: button.dataset.rematchMode }));
}
refs.clearHistoryBtn?.addEventListener("click", clearMatchHistory);
refs.startTestBtn.addEventListener("click", () => {
  if (refs.startTestBtn.disabled) return;
  refs.startTestBtn.disabled = true;
  playSound("tap");
  sendSocket({ type: "start_test_room" });
  // Re-evaluate disabled state once the room transitions; guard against stuck UI if server stalls.
  window.setTimeout(() => render(), 1200);
});
refs.discardPileBtn.addEventListener("click", discardToPile);
refs.deckPileBtn.addEventListener("click", drawFromDeck);
refs.hintBtn?.addEventListener("click", showHint);
refs.cancelSelectionBtn.addEventListener("click", () => {
  clearSelection();
  playSound("tap");
  render();
});
refs.discardDeadBtn.addEventListener("click", () => {
  const card = selectedCard();
  if (!card) {
    return;
  }
  animateCardToElement(card.id, refs.discardPileBtn, "discard");
  playSound("tap");
  sendSocket({
    type: "discard_dead",
    cardId: card.id,
  });
});
refs.rematchBtn.addEventListener("click", () => {
  if (refs.rematchBtn.disabled) return;
  // Prevent double-click spam that would fire the WS message twice and briefly confuse the vote counter.
  refs.rematchBtn.disabled = true;
  sendSocket({ type: "rematch" });
  playSound("tap");
  // The server's next room_snapshot flips disabled back via render(); if the round-trip stalls, re-enable after 1.2s.
  window.setTimeout(() => {
    if (clientState.roomPhase === "finished") {
      render();
    }
  }, 1200);
});
// Phones: press-and-hold on the board shows a magnifier; release on a target to place.
const touchAim = createTouchAim({
  canvas,
  boardSize: BOARD_SIZE,
  canAim: () => canChooseCard() && Boolean(selectedCard()) && clientState.legalTargets.length > 0,
  isLegal: (cellId) => clientState.legalTargets.includes(cellId),
  place: placeSelectedCardAt,
  onAim: (cellId) => {
    if (cellId == null) return;
    clientState.keyboardBoardIndex = clientState.legalTargets.indexOf(cellId);
    drawBoard();
  },
  haptic: () => triggerHaptic([4]),
});
canvas.addEventListener("click", handleBoardClick);

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  clientState.deferredInstallPrompt = event;
  updateInstallButton();
});

window.addEventListener("appinstalled", () => {
  clientState.appInstalled = true;
  clientState.deferredInstallPrompt = null;
  updateInstallButton();
  setFlashMessage(t("install.installed"));
  render();
});

document.addEventListener(
  "pointerdown",
  () => {
    ensureAudioContext();
  },
  { passive: true }
);

// The board is canvas-rendered, so a screen reader cannot perceive the highlighted
// keyboard cursor moving between legal target cells. Announce the cell label (e.g.
// "K♣") plus its position in the legal-target list so SR users can navigate by ear,
// mirroring the placement announcements in applyGameUpdate.
function announceBoardCursorCell() {
  const targets = clientState.legalTargets;
  if (targets.length === 0) {
    return;
  }
  const cellId = targets[clientState.keyboardBoardIndex] ?? targets[0];
  const label = clientState.game?.board?.[cellId]?.label || t("announce.emptyCell");
  announcePolite(
    t("announce.boardCursor", { cell: label, n: targets.length, i: clientState.keyboardBoardIndex + 1 })
  );
}

// Hand cards get a visual `.focused` highlight on arrow navigation, but the buttons are
// rebuilt every render so native focus can't persist on them. Announce the focused card
// label, its hand position, and whether it is currently playable so SR/keyboard-only users
// get the same read sighted players get from the highlight.
function announceHandCard() {
  const hand = yourHand();
  if (hand.length === 0) {
    return;
  }
  const card = hand[clientState.keyboardHandIndex];
  if (!card) {
    return;
  }
  const team = yourPlayer()?.team;
  const playable = Boolean(team) && getLegalTargets(clientState.game, card, team).length > 0;
  announcePolite(
    t("announce.handCard", {
      card: card.label,
      n: hand.length,
      i: clientState.keyboardHandIndex + 1,
      state: playable ? t("announce.handCardPlayable") : t("announce.handCardDead"),
    })
  );
}

function navigateBoardCursor(direction) {
  const targets = clientState.legalTargets;
  if (targets.length === 0) {
    return;
  }
  const currentCellId = targets[clientState.keyboardBoardIndex] ?? targets[0];
  const currentRow = Math.floor(currentCellId / BOARD_SIZE);
  const currentCol = currentCellId % BOARD_SIZE;

  if (direction === "left" || direction === "right") {
    const step = direction === "right" ? 1 : -1;
    clientState.keyboardBoardIndex =
      (clientState.keyboardBoardIndex + step + targets.length) % targets.length;
    announceBoardCursorCell();
    return;
  }

  const step = direction === "down" ? 1 : -1;
  let bestIndex = -1;
  let bestScore = Infinity;
  for (let i = 0; i < targets.length; i += 1) {
    const cell = targets[i];
    const row = Math.floor(cell / BOARD_SIZE);
    const col = cell % BOARD_SIZE;
    const rowDelta = (row - currentRow) * step;
    if (rowDelta <= 0) {
      continue;
    }
    const score = rowDelta * BOARD_SIZE + Math.abs(col - currentCol);
    if (score < bestScore) {
      bestScore = score;
      bestIndex = i;
    }
  }
  if (bestIndex === -1) {
    // wrap around: find closest row in opposite direction
    bestScore = Infinity;
    for (let i = 0; i < targets.length; i += 1) {
      const cell = targets[i];
      const row = Math.floor(cell / BOARD_SIZE);
      const col = cell % BOARD_SIZE;
      const score = (step > 0 ? row : BOARD_SIZE - row) * BOARD_SIZE + Math.abs(col - currentCol);
      if (score < bestScore) {
        bestScore = score;
        bestIndex = i;
      }
    }
  }
  if (bestIndex >= 0) {
    clientState.keyboardBoardIndex = bestIndex;
  }
  announceBoardCursorCell();
}

function confirmBoardCursorPlay() {
  const card = selectedCard();
  const targets = clientState.legalTargets;
  if (!card || targets.length === 0) {
    return;
  }
  const targetCellId = targets[clientState.keyboardBoardIndex] ?? targets[0];
  animateCardToPoint(card.id, pointForBoardCell(targetCellId), "board");
  playSound("tap");
  sendSocket({
    type: "play_card",
    cardId: card.id,
    targetCellId,
  });
}

document.addEventListener("keydown", (event) => {
  ensureAudioContext();
  const key = event.key.toLowerCase();
  const activeElement = document.activeElement;
  const isTypingTarget =
    activeElement instanceof HTMLInputElement ||
    activeElement instanceof HTMLTextAreaElement ||
    (activeElement && activeElement.isContentEditable);

  if (isTypingTarget) {
    return;
  }

  // Focus inside the in-game settings sheet / chat drawer: let its own controls own the keys
  // (Escape is handled by the capture listener in the P3a controller).
  if (isFocusInGameOverlay(activeElement)) {
    return;
  }

  // Enter, Space and the arrow keys belong to the focused control. The shortcuts below used to
  // run whatever had focus: Enter on 선택 취소 placed the chip, Enter on 도움말 selected a card.
  // Only the board, the page itself and the hand cards keep the game keys.
  const navigationKey = key === "enter" || key === " " || key.startsWith("arrow");
  const focusedCard = activeElement instanceof Element ? activeElement.closest("#hand-container .card-button") : null;
  if (focusedCard) {
    const index = Array.prototype.indexOf.call(refs.handContainer.querySelectorAll(".card-button"), focusedCard);
    if (index >= 0) clientState.keyboardHandIndex = index;
    // The card's own click handler selects the focused card (not the stale keyboard index).
    if (key === "enter" || key === " ") return;
  } else if (navigationKey && ownsNavigationKeys(activeElement)) {
    return;
  }

  if (refs.helpModal && !refs.helpModal.hidden && key === "escape") {
    event.preventDefault();
    closeHelpModal();
    return;
  }
  if (refs.statsModal && !refs.statsModal.hidden && key === "escape") {
    event.preventDefault();
    closeStatsModal();
    return;
  }
  if (refs.modesModal && !refs.modesModal.hidden && key === "escape") {
    event.preventDefault();
    closeModesModal();
    return;
  }
  if (refs.replayModal && !refs.replayModal.hidden && key === "escape") {
    event.preventDefault();
    closeReplayModal();
    return;
  }
  if (key === "escape" && tutorialMachine.active && !selectedCard()) {
    // First Esc cancels a selection (handled below); a second Esc with nothing selected
    // dismisses the coach so the shortcut can't end the lesson by accident.
    event.preventDefault();
    tutorialMachine.finish("skipped");
    return;
  }
  if (key === "?" || (event.shiftKey && key === "/")) {
    event.preventDefault();
    if (refs.helpModal?.hidden) {
      openHelpModal();
    } else {
      closeHelpModal();
    }
    return;
  }

  if (key === "f") {
    toggleFullscreen();
    return;
  }

  if (key === "h" && canShowHint()) {
    event.preventDefault();
    showHint();
    return;
  }

  if (key === "r") {
    if (!refs.rematchBtn || refs.rematchBtn.disabled || refs.rematchBtn.hidden) {
      return;
    }
    event.preventDefault();
    refs.rematchBtn.click();
    return;
  }

  if (key === "c" && !event.ctrlKey && !event.metaKey && !event.altKey && clientState.roomCode && !clientState.localMode) {
    event.preventDefault();
    copyRoomLink().catch(() => {
      setFlashMessage(t("share.copyLinkFailed"));
      render();
    });
    return;
  }

  if (key === "escape") {
    event.preventDefault();
    if (!refs.welcomeCard?.hidden) {
      dismissWelcome();
    } else if (clientState.selectedCardId != null) {
      clearSelection();
      render();
    }
    return;
  }

  if (!canChooseCard()) {
    return;
  }

  const inBoardNav = clientState.selectedCardId != null && clientState.legalTargets.length > 0;
  if (inBoardNav) {
    if (key === "arrowright") {
      event.preventDefault();
      navigateBoardCursor("right");
      render();
      return;
    }
    if (key === "arrowleft") {
      event.preventDefault();
      navigateBoardCursor("left");
      render();
      return;
    }
    if (key === "arrowdown") {
      event.preventDefault();
      navigateBoardCursor("down");
      render();
      return;
    }
    if (key === "arrowup") {
      event.preventDefault();
      navigateBoardCursor("up");
      render();
      return;
    }
    if (key === "enter" || key === " ") {
      event.preventDefault();
      confirmBoardCursorPlay();
      return;
    }
  }

  const hand = yourHand();
  if (hand.length === 0) {
    return;
  }

  if (key === "arrowright" || key === "arrowdown") {
    event.preventDefault();
    clientState.keyboardHandIndex = (clientState.keyboardHandIndex + 1) % hand.length;
    render();
    announceHandCard();
    return;
  }

  if (key === "arrowleft" || key === "arrowup") {
    event.preventDefault();
    clientState.keyboardHandIndex = (clientState.keyboardHandIndex - 1 + hand.length) % hand.length;
    render();
    announceHandCard();
    return;
  }

  if (key === "enter") {
    event.preventDefault();
    setSelectedCard(hand[clientState.keyboardHandIndex].id);
    return;
  }

  if (key === "a") {
    event.preventDefault();
    selectFirstUsefulCard();
    return;
  }

  if (key === "b") {
    event.preventDefault();
    playFirstAvailableTarget();
  }
});

// On-screen keyboard: iOS Safari and Chrome (resizes-visual) shrink only the visual viewport, so
// a bottom sheet stays under the keyboard. Expose how much of the layout viewport the keyboard
// covers and how tall the visible area is; the chat sheet uses both while its input has focus.
(() => {
  const vv = window.visualViewport;
  if (!vv) return;
  const root = document.documentElement;
  let frame = 0;
  const sync = () => {
    frame = 0;
    const inset = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    root.style.setProperty("--kb-inset", `${inset}px`);
    root.style.setProperty("--vv-h", `${Math.round(vv.height)}px`);
    positionHintCallout();
  };
  const schedule = () => {
    if (!frame) frame = window.requestAnimationFrame(sync);
  };
  vv.addEventListener("resize", schedule, { passive: true });
  vv.addEventListener("scroll", schedule, { passive: true });
  sync();
})();

window.render_game_to_text = serializeState;
window.advanceTime = () => {
  render();
};
window.sequenceTest = {
  send(payload) {
    sendSocket(payload);
  },
  applyJoinServerErrorHint(message) {
    applyJoinServerErrorHint(message);
  },
  clearJoinServerErrorHint() {
    clearJoinServerErrorHint();
  },
  // Test-only: lets ui-regression simulate a server protocol bump without spinning up a
  // separate server build. Only sets UI state (banner + flash); a malicious caller could
  // self-inflict the banner but would damage no one else, so the surface is acceptable.
  triggerProtocolMismatch(serverVersion) {
    warnProtocolMismatch(serverVersion);
  },
  // Audio/haptic introspection for ui-regression. Headless Chromium has no audio device,
  // so visual/canvas assertions can confirm the *intent* to play a sound by reading the
  // last-requested name. Haptic intent is similarly mirrored at window.__sequenceLastHaptic.
  audio: {
    get lastSoundPlayed() { return window.__sequenceLastSound || null; },
    get soundHistory() { return [...(window.__sequenceSoundHistory || [])]; },
    get lastHapticPattern() { return window.__sequenceLastHaptic || null; },
    get hapticHistory() { return [...(window.__sequenceHapticHistory || [])]; },
    get audioMuted() { return clientState.audioMuted; },
    get hapticsMuted() { return clientState.hapticsMuted; },
    get mediaFeedbackUnlocked() { return mediaFeedbackUnlocked; },
    get hapticsSupported() { return isVibrationSupported(); },
    get soundVolumePercent() { return clientState.soundVolume; },
    get hapticsIntensityPercent() { return clientState.hapticsIntensity; },
    reset() {
      window.__sequenceLastSound = null;
      window.__sequenceLastHaptic = null;
      window.__sequenceSoundHistory = [];
      window.__sequenceHapticHistory = [];
    },
  },
  // Sequence-cascade visual state for ui-regression. Returns a snapshot of the active
  // cascade (cells, team, elapsedMs) or null if no cascade is currently animating.
  get sequenceCascade() {
    const c = clientState.sequenceCascade;
    if (!c) return null;
    return { cells: [...c.cells], team: c.team, elapsedMs: performance.now() - c.startedAt };
  },
  // Victory-wash visual state, same shape — null when no wash is animating.
  get victoryWash() {
    const w = clientState.victoryWash;
    if (!w) return null;
    return { team: w.team, elapsedMs: performance.now() - w.startedAt };
  },
  // Fast-play tempo introspection for ui-regression: current tempo factor and the
  // duration the most recent card flight launched with.
  animation: {
    get tempo() {
      return animationTempo();
    },
    get lastFlightDurationMs() {
      return lastFlightDurationMs;
    },
    get lastChipPlaceDurationMs() {
      return lastChipPlaceDurationMs;
    },
    get lastChipRemoveDurationMs() {
      return lastChipRemoveDurationMs;
    },
  },
  // Daily-challenge introspection for ui-regression: current challenge metadata plus the
  // persisted results/stats caches and the derived streak.
  get daily() {
    return {
      todayKey: dailyDateKey(),
      challenge: clientState.dailyChallenge ? { ...clientState.dailyChallenge } : null,
      results: JSON.parse(JSON.stringify(dailyResultsCache)),
      stats: JSON.parse(JSON.stringify(soloStatsCache)),
      streak: computeDailyStreak(dailyResultsCache, dailyDateKey()),
      lastShareText: window.__sequenceLastDailyShareText || null,
    };
  },
  // Tutorial introspection for ui-regression: machine position + persistence flag.
  get tutorial() {
    return {
      active: tutorialMachine.active,
      stepIndex: tutorialMachine.stepIndex,
      stepId: tutorialMachine.step?.id || null,
      done: isTutorialDone(),
    };
  },
  // Test-only: finishes the active LOCAL solo game immediately so ui-regression can
  // exercise the victory/daily-result/share surface without simulating a full match.
  // Local mode only — nothing server-side is touched, and a user "cheating" their own
  // on-device stats with this is equivalent to editing their own localStorage.
  debugFinishLocalSoloGame(winner = "A") {
    if (!clientState.localMode || !localSoloRuntime?.room?.game) return false;
    const game = localSoloRuntime.room.game;
    if (game.phase === "finished") return false;
    localSoloRuntime.clearBotTimer();
    game.phase = "finished";
    game.winner = winner === "B" ? "B" : "A";
    localSoloRuntime.markFinishedIfNeeded();
    localSoloRuntime.emit(t("victory.winnerFlash", { team: TEAM_LABELS[game.winner] }));
    return true;
  },
};

if ("serviceWorker" in navigator) {
  // The register() call goes through a pinned Trusted Types policy (client/bot-worker-client.js,
  // shared with the bot worker) that only produces our own script URLs, so a future XSS
  // cannot redirect service worker registration to an attacker-controlled URL.
  const SW_URL = "./service-worker.js";
  const swScriptUrl = trustedScriptURL(SW_URL);
  window.addEventListener("load", () => {
    navigator.serviceWorker.register(swScriptUrl)
      .then((registration) => {
        // Long-lived tabs (gameplay sessions running for hours) used to miss new deploys
        // until the user manually refreshed because the browser only checks for SW updates
        // on navigation. Polling registration.update() once an hour catches a fresh
        // service-worker.js (already served with no-cache + must-revalidate) and triggers
        // the existing controllerchange flash + reload prompt.
        if (registration && typeof registration.update === "function") {
          const updateInterval = setInterval(() => {
            registration.update().catch(() => {});
          }, 60 * 60 * 1000);
          // Stop polling if the page is hidden long enough that the OS suspends the tab —
          // the next visibility change re-fires this register flow.
          window.addEventListener("pagehide", () => clearInterval(updateInterval), { once: true });
        }
      })
      .catch(() => {});
  });
  const swHadInitialController = !!navigator.serviceWorker.controller;
  let swReloadPrompted = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (swReloadPrompted) return;
    // 페이지가 controller 없이 로드된 경우의 controllerchange는 첫 SW 설치(clients.claim)
    // 이지 진짜 업데이트가 아님. 첫 방문자에게 "새 버전 있음" 배너를 띄우면 안 된다.
    if (!swHadInitialController) {
      return;
    }
    swReloadPrompted = true;
    showUpdateBanner();
    // The flash message stays as a visible secondary signal for users who dismiss the banner
    // by tabbing away — the banner is the primary CTA but a single mechanism risks missing
    // users on screen readers that announce only one polite live region at a time.
    const message = t("banner.update.text");
    setFlashMessage(message);
    announceAssertive(message);
  });
}

function showUpdateBanner() {
  if (!refs.updateBanner) return;
  refs.updateBanner.hidden = false;
}

function hideUpdateBanner() {
  if (!refs.updateBanner) return;
  refs.updateBanner.hidden = true;
}

const CLIENT_ERROR_APP_VERSION = "sequence-arena-client-1";
const CLIENT_PROTOCOL_VERSION = 1;
let protocolWarningShown = false;

function warnProtocolMismatch(serverVersion) {
  if (protocolWarningShown) return;
  protocolWarningShown = true;
  setFlashMessage(t("banner.update.protocol", { server: serverVersion, client: CLIENT_PROTOCOL_VERSION }));
  // Reuse the SW update banner — protocol mismatch and "new SW installed" both mean
  // "client code is stale, please refresh", so showing two competing UX surfaces would
  // dilute the signal. The persistent banner with a "지금 새로고침" button is the
  // strongest call to action we have; flash text alone is easy to miss in long-lived
  // game sessions where the player is focused on the board.
  try {
    showUpdateBanner();
  } catch {
    // showUpdateBanner is declared after this function in the source order — defensive
    // try/catch covers the rare path where this fires during module init.
  }
  try {
    announceAssertive(t("banner.update.announce"));
  } catch {
    // announcePolite/Assertive may not be ready in very early boot; ignore.
  }
  render();
}
let recentErrorBeaconCount = 0;
const MAX_ERROR_BEACONS_PER_SESSION = 20;
const ERROR_BEACON_DEDUPE_MS = 30_000;
const recentErrorBeaconKeys = new Map();

function reportClientError(kind, message, details = {}) {
  if (isStaticPagesHost()) {
    return;
  }
  if (recentErrorBeaconCount >= MAX_ERROR_BEACONS_PER_SESSION) {
    return;
  }
  if (!message || typeof message !== "string") {
    return;
  }
  if (kind !== "web-vitals") {
    const now = Date.now();
    const key = `${kind}|${message.slice(0, 160)}|${details.source || ""}|${details.line || ""}|${details.column || ""}`;
    if (recentErrorBeaconKeys.get(key) > now - ERROR_BEACON_DEDUPE_MS) {
      return;
    }
    recentErrorBeaconKeys.set(key, now);
    if (recentErrorBeaconKeys.size > MAX_ERROR_BEACONS_PER_SESSION * 2) {
      recentErrorBeaconKeys.delete(recentErrorBeaconKeys.keys().next().value);
    }
  }
  recentErrorBeaconCount += 1;
  const payload = JSON.stringify({
    kind,
    message: message.slice(0, 500),
    source: typeof details.source === "string" ? details.source : undefined,
    line: typeof details.line === "number" ? details.line : undefined,
    column: typeof details.column === "number" ? details.column : undefined,
    stack: typeof details.stack === "string" ? details.stack.slice(0, 1200) : undefined,
    vitals: details.vitals && typeof details.vitals === "object" ? details.vitals : undefined,
    userAgent: navigator.userAgent?.slice(0, 300),
    appVersion: CLIENT_ERROR_APP_VERSION,
  });
  try {
    if (navigator.sendBeacon?.("/client-error", new Blob([payload], { type: "application/json" }))) {
      return;
    }
  } catch {
    // sendBeacon may not be supported or may throw for unusual payloads; fall back to fetch keepalive.
  }
  try {
    fetch("/client-error", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Swallow: error reporting must never crash the app.
  }
}

window.addEventListener("error", (event) => {
  reportClientError("error", event.message || "Unknown client error", {
    source: event.filename,
    line: event.lineno,
    column: event.colno,
    stack: event.error?.stack,
  });
});

window.addEventListener("unhandledrejection", (event) => {
  const reason = event.reason;
  const message = reason instanceof Error ? reason.message : String(reason);
  const stack = reason instanceof Error ? reason.stack : undefined;
  reportClientError("unhandledrejection", message || "Unhandled promise rejection", { stack });
});

function observeWebVitals() {
  if (typeof PerformanceObserver !== "function") {
    return;
  }
  let lcp = null;
  let clsTotal = 0;
  let maxInp = 0;
  const trySend = () => {
    if (lcp == null && clsTotal === 0 && maxInp === 0) return;
    // navigator.connection is Chrome/Edge/Android-WebView-only — Safari and Firefox don't
    // expose it. Feature-detect and pass null so the server can distinguish "we don't know"
    // from "user is on slow-2g". The signal lets ops correlate p95 LCP spikes with a flood
    // of cellular sessions vs an actual app regression.
    const connection =
      typeof navigator !== "undefined"
        ? navigator.connection || navigator.mozConnection || navigator.webkitConnection
        : null;
    const effectiveType = typeof connection?.effectiveType === "string" ? connection.effectiveType : null;
    const saveData = typeof connection?.saveData === "boolean" ? connection.saveData : null;
    reportClientError("web-vitals", "web-vitals-sample", {
      vitals: {
        lcpMs: lcp != null ? Math.round(lcp) : null,
        cls: Math.round(clsTotal * 1000) / 1000,
        inpMs: Math.round(maxInp),
        viewport: `${window.innerWidth}x${window.innerHeight}`,
        effectiveType,
        saveData,
      },
    });
  };

  try {
    const lcpObserver = new PerformanceObserver((list) => {
      const entries = list.getEntries();
      if (entries.length > 0) {
        lcp = entries[entries.length - 1].renderTime || entries[entries.length - 1].startTime;
      }
    });
    lcpObserver.observe({ type: "largest-contentful-paint", buffered: true });
  } catch {
    // LCP not supported
  }

  try {
    const clsObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (!entry.hadRecentInput) {
          clsTotal += entry.value;
        }
      }
    });
    clsObserver.observe({ type: "layout-shift", buffered: true });
  } catch {
    // CLS not supported
  }

  try {
    const eventObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.duration > maxInp) {
          maxInp = entry.duration;
        }
      }
    });
    eventObserver.observe({ type: "event", buffered: true, durationThreshold: 40 });
  } catch {
    // Event timing not supported
  }

  // Send once after the page has stabilised (10s) and again when the tab becomes hidden.
  window.setTimeout(trySend, 10_000);
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState === "hidden") {
        trySend();
      }
    },
    { passive: true }
  );
}

function printConsoleBanner() {
  // Suppress the banner for headless Playwright (which sets webdriver) so regression logs stay focused.
  if (navigator.webdriver) return;
  const brand = "%cSequence Arena";
  const brandStyle =
    "font: 900 28px/1 'Trebuchet MS', sans-serif; color: #fff8e9; background: linear-gradient(135deg, #10372e, #c99a3c); padding: 10px 18px; border-radius: 8px;";
  const info = "%cGitHub Pages 정적판 · https://concrete-sangminlee.github.io/sequence-arena/";
  const infoStyle = "color: #68766e; font: 600 12px 'Inter', sans-serif; padding-left: 4px;";
  const warnStyle = "color: #b01d3c; font: 900 16px 'Inter', sans-serif;";
  const detailStyle = "color: #68766e; font: 500 12px 'Inter', sans-serif; padding-left: 4px;";
  try {
    console.log(brand + "\n" + info, brandStyle, infoStyle);
    console.log(
      "%c주의: Self-XSS 경고",
      warnStyle
    );
    console.log(
      "%c누가 콘솔에 코드를 붙여넣으라고 하면 절대 붙여넣지 마세요. 방 코드·세션·계정이 탈취될 수 있습니다. 보안 제보는 https://github.com/concrete-sangminlee/sequence-arena/security/advisories/new 로 보내주세요.",
      detailStyle
    );
  } catch {
    // Some environments (strict Safari, embedded WebViews) restrict %c styling; swallow silently.
  }
}

printConsoleBanner();

observeWebVitals();

// The help-modal build label is fetched once at boot; its state is kept so applyLocale() can
// repaint it in the other language. kind: "checking" | "static" | "version" | "error".
const buildVersionState = { kind: "checking", version: "" };

function renderBuildVersion() {
  const target = document.getElementById("help-build-version");
  if (!target) return;
  if (buildVersionState.kind === "static") {
    target.textContent = t("conn.staticBuild");
  } else if (buildVersionState.kind === "version") {
    target.textContent = t("help.build.version", { hash: buildVersionState.version.slice(0, 8) });
  } else if (buildVersionState.kind === "error") {
    target.textContent = t("help.build.error");
  } else {
    target.textContent = t("help.build.checking");
  }
}

async function fetchBuildVersion() {
  const target = document.getElementById("help-build-version");
  if (!target) return;
  if (isStaticPagesHost()) {
    buildVersionState.kind = "static";
    renderBuildVersion();
    target.setAttribute("data-build-version", "github-pages-static");
    return;
  }
  try {
    // Cap the fetch so a slow or hung /healthz never leaves the help-modal label stuck at
    // "버전 확인 중…". 5s is generous compared to typical Render p95 (<200ms) but tolerates
    // cellular jitter; AbortError lands in the catch and shows the friendly fallback.
    const signal = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(5000) : undefined;
    const response = await fetch("/healthz", { cache: "no-store", signal });
    if (!response.ok) throw new Error(`healthz ${response.status}`);
    const payload = await response.json();
    const version = typeof payload.version === "string" ? payload.version : "unknown";
    buildVersionState.kind = "version";
    buildVersionState.version = version;
    renderBuildVersion();
    target.setAttribute("data-build-version", version);
  } catch {
    buildVersionState.kind = "error";
    renderBuildVersion();
  }
}

fetchBuildVersion();
watchNotificationPermission();

// Wire the network/reconnect slice (client/net-client.js) to the app's shared state and peer
// functions through its single bindNetClientContext() binding point — mirrors the board-paint /
// board-render precedent. Placed here (right before the boot connectSocket()) so every injected
// identifier, including the late-declared const CLIENT_PROTOCOL_VERSION and warnProtocolMismatch /
// reportClientError, is already defined. urlRoomCode is a module const passed by value; the shared
// let spectatorClosedRecoveryAttempted and the live localSoloRuntime instance are threaded via
// getter/setter callbacks so both app.js and the module observe the same value.
bindNetClientContext({
  clientState,
  refs,
  safeLocalStorage,
  STORAGE_KEYS,
  urlRoomCode,
  CLIENT_PROTOCOL_VERSION,
  DEFAULT_MAX_MATCH_HISTORY,
  getLocalSoloRuntime: () => localSoloRuntime,
  getSpectatorClosedRecoveryAttempted: () => spectatorClosedRecoveryAttempted,
  setSpectatorClosedRecoveryAttempted: (value) => {
    spectatorClosedRecoveryAttempted = value;
  },
  render,
  setFlashMessage,
  reportClientError,
  warnProtocolMismatch,
  shouldReconnectSavedRoom,
  reconnectToSavedRoom,
  maybeAutoJoinSharedRoom,
  announceAssertive,
  announcePolite,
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
  markPlayerActionTempo,
  applyQueueStatus,
  applyMatchFound,
  engineText,
});

// Must run AFTER bindNetClientContext(): it calls net-client helpers (clearReconnectCountdownTimer,
// hideOfflineBanner). Calling it earlier threw on every returning visit to the static host (a saved
// session exists), which aborted boot before the net-client was bound, so sendSocket() later failed
// and selected cards could not be placed on the board.
pruneOfflineRuntimeRecoveredState();

// Mode deep links. ?mode=daily auto-starts today's challenge — the share text and the PWA
// shortcut land here so a recipient reaches the same dated puzzle in one tap. ?mode=solo (the
// link in puzzle and gauntlet share texts) opens the modes dialog that holds that content.
// The parameter is consumed and stripped immediately (refresh must not force-restart a run),
// and an explicit ?room= invite is the stronger intent, so it wins when both are present.
// Must run AFTER pruneOfflineRuntimeRecoveredState(): on the static host that prune wipes any
// state with a roomCode, including the "SOLO" room this just started, which left a blank page.
(() => {
  const bootUrl = new URL(window.location.href);
  const mode = bootUrl.searchParams.get("mode");
  if (mode !== "daily" && mode !== "solo") {
    return;
  }
  bootUrl.searchParams.delete("mode");
  window.history.replaceState({}, "", bootUrl);
  if (normalizedUrlRoomCode) {
    return;
  }
  if (mode === "daily") {
    startOfflineSolo({ daily: true });
  } else {
    openModesModal();
  }
})();

// ---- Crisp board on HiDPI screens -------------------------------------------------------
// The painters draw in a fixed BOARD_LOGICAL_SIZE (1000) space. The canvas backing store used
// to be fixed at 1000px too, so on a 2x laptop the ~780px board was upscaled from 1000 device
// pixels into ~1560 and looked soft. Size the backing store to displayed size × DPR (never
// below the logical size, capped for memory) and install a base transform that maps logical
// units to device pixels. Click hit-testing divides by canvas.width/rect.width, so it is
// unaffected. Resetting canvas.width clears the transform, so it is re-applied every sync.
function syncBoardCanvasResolution() {
  const cssSize = canvas.getBoundingClientRect().width;
  if (!(cssSize > 0)) return false;
  // The compact flag can flip without the backing size changing (it is floored at 1000px),
  // so a flip alone also asks for a repaint.
  const compactFlipped = boardIsCompact !== cssSize < COMPACT_BOARD_MAX_CSS_PX;
  boardIsCompact = cssSize < COMPACT_BOARD_MAX_CSS_PX;
  const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), 3);
  const backing = Math.max(BOARD_LOGICAL_SIZE, Math.min(BOARD_BACKING_MAX_PX, Math.round(cssSize * dpr)));
  const changed = compactFlipped || canvas.width !== backing || canvas.height !== backing;
  if (changed) {
    canvas.width = backing;
    canvas.height = backing;
  }
  const scale = backing / BOARD_LOGICAL_SIZE;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  return changed;
}

let boardResolutionFrame = 0;
function scheduleBoardResolutionSync() {
  if (boardResolutionFrame) return;
  boardResolutionFrame = requestAnimationFrame(() => {
    boardResolutionFrame = 0;
    if (syncBoardCanvasResolution()) drawBoard();
  });
}

syncBoardCanvasResolution();
if (typeof ResizeObserver === "function") {
  new ResizeObserver(scheduleBoardResolutionSync).observe(canvas);
}
// devicePixelRatio changes (browser zoom, moving the window to another monitor) fire resize.
window.addEventListener("resize", scheduleBoardResolutionSync, { passive: true });

connectSocket();
render();
// Read by client/boot-guard.js: keep this the last statement, so a boot that throws anywhere
// above leaves it unset and the guard can offer a reload.
window.__sequenceArenaBooted = true;
