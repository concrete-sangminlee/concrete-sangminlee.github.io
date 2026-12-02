import {
  TEAM_META,
  createGame,
  discardDeadCard,
  discardPendingCard,
  drawReplacementCard,
  getCurrentPlayer,
  playCard,
  serializeViewerGame,
} from "./game-core.js";
import { BOT_DIFFICULTIES, chooseBotAction, normalizeBotDifficulty } from "./bot-ai.js";
import { createSeededRng } from "./rng.js";
import { buildReplayRecord, MAX_REPLAY_MOVES } from "./replay.js";
import { explainMove } from "./analysis.js";

// Korean subject particle for a generated name: 이 after a final consonant, 가 otherwise
// ("코발트 봇이", "루비 민지가"). Non-Hangul endings keep 이, the previous fixed choice.
function subjectParticle(word) {
  const code = String(word || "").trim().slice(-1).charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 === 0 ? "가" : "이";
  return "이";
}

const LOCAL_ROOM_CODE = "SOLO";
const LOCAL_BOT_SESSION_ID = "local-cobalt-bot";
const LOCAL_BOT_NAME = "코발트 봇";
const LOCAL_BOT_DELAY_MS = 650;
const BOT_TIMER_PENDING = Symbol("bot-timer-pending");

function randomSessionId() {
  return globalThis.crypto?.randomUUID?.() || `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

// Every local match needs a seed so it is replayable. Callers that do not pass one (plain
// offline solo) get an ephemeral seed generated here; daily/tutorial/rematch pass explicit
// seeds, so their reproducible-puzzle contract is unaffected.
function randomReplaySeed() {
  return `solo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function makeSeatSummary(seats) {
  return seats.map((seat) => ({
    seatIndex: seat.seatIndex,
    team: seat.team,
    teamName: TEAM_META[seat.team].name,
    occupied: true,
    connected: seat.connected,
    isBot: Boolean(seat.isBot),
    name: seat.name,
  }));
}

function makeSeats(sessionId, name) {
  return [
    {
      seatIndex: 0,
      team: "A",
      sessionId,
      name,
      connected: true,
      isBot: false,
    },
    {
      seatIndex: 1,
      team: "B",
      sessionId: LOCAL_BOT_SESSION_ID,
      name: LOCAL_BOT_NAME,
      connected: true,
      isBot: true,
    },
  ];
}

export class LocalSoloRuntime {
  // `chooseAction(game, player, difficulty)` picks the bot's move. It may return the action or
  // a Promise of it: the browser passes one that runs the search in a Web Worker, because the
  // top tiers search for up to a second or more on a phone and froze the page meanwhile.
  constructor({ onSnapshot = null, timerApi = globalThis, botDelayMs = LOCAL_BOT_DELAY_MS, chooseAction = chooseBotAction } = {}) {
    this.onSnapshot = onSnapshot;
    this.timerApi = timerApi;
    this.botDelayMs = botDelayMs;
    this.chooseAction = chooseAction;
    // Bumped whenever a pending bot turn must be abandoned, so a search result that arrives
    // after a restart or a new game is ignored.
    this.botTurnToken = 0;
    this.room = null;
    this.botTimer = null;
    this.matchNumber = 0;
    this.lastRecordedMatchNumber = 0;
    this.matchHistory = [];
    this.seed = "";
    this.daily = null;
    this.rng = Math.random;
    // Ordered list of the initiating move each turn made (human + bot), keyed to the
    // current seed/matchNumber; replayed by shared/replay.js to reproduce the match.
    this.replayMoves = [];
    this.replayTruncated = false;
  }

  clearBotTimer() {
    if (this.botTimer != null && this.botTimer !== BOT_TIMER_PENDING) {
      this.timerApi.clearTimeout?.(this.botTimer);
    }
    this.botTimer = null;
    this.botTurnToken += 1;
    if (this.room) {
      this.room.botThinkingSeatIndex = null;
    }
  }

  start({ name = "플레이어", sessionId = "", difficulty = BOT_DIFFICULTIES.smart, seed = "", daily = null, tutorial = false, setupMoves = null, mode = null } = {}) {
    this.clearBotTimer();
    const cleanName = String(name || "플레이어").trim().slice(0, 40) || "플레이어";
    const cleanSessionId = sessionId || randomSessionId();
    const seats = makeSeats(cleanSessionId, cleanName);
    this.matchNumber += 1;
    // A seed makes the whole match deterministic: board layout, deck order, both hands,
    // and every reshuffle/draw flow through one PRNG stream (bot decisions are already
    // deterministic). The daily challenge relies on this to hand every player the same
    // puzzle. Every local game now gets a seed so it is replayable: a seedless caller
    // gets an ephemeral seed generated here (the previous seedless Math.random path was
    // not reproducible), while explicit seeds (daily/tutorial/rematch) are used verbatim,
    // preserving their shared-puzzle contract.
    this.seed = typeof seed === "string" && seed ? seed : randomReplaySeed();
    this.rng = createSeededRng(this.seed);
    this.replayMoves = [];
    this.replayTruncated = false;
    this.daily =
      daily && typeof daily === "object" && typeof daily.dateKey === "string" && Number.isFinite(Number(daily.number))
        ? { dateKey: daily.dateKey, number: Math.max(1, Math.trunc(Number(daily.number))) }
        : null;
    this.tutorial = tutorial === true;
    // Optional solo-mode context (puzzle / gauntlet / survival / time-attack). Carried through
    // into matchHistory/finish so the client (app.js) can feed Phase 2 progression the right
    // mode + grant puzzle-completion achievements. Purely descriptive metadata — it never alters
    // the rules, and daily/tutorial keep their existing locks below.
    this.mode = mode && typeof mode === "object" ? mode : null;
    this.room = {
      code: LOCAL_ROOM_CODE,
      phase: "playing",
      teamSize: 1,
      seats,
      game: createGame(seats, this.rng),
      // One shared daily puzzle must mean one shared opponent, so daily locks the bot
      // to the standard difficulty regardless of the caller's solo preference. The guided
      // tutorial game locks to easy instead — a first-timer should not lose their very
      // first game to the strategic bot mid-lesson.
      botDifficulty: this.tutorial
        ? BOT_DIFFICULTIES.easy
        : this.daily
          ? BOT_DIFFICULTIES.smart
          : normalizeBotDifficulty(difficulty),
      botThinkingSeatIndex: null,
      rematchMode: "host",
      rematchVotes: [],
      chatMessages: [],
      matchStartedAt: Date.now(),
      matchNumber: this.matchNumber,
      dailyChallenge: this.daily,
      tutorialMode: this.tutorial,
      mode: this.mode,
    };
    this.room.game.matchNumber = this.matchNumber;
    // A puzzle starts from a curated position: apply the deterministic setupMoves prefix through
    // the SAME seeded engine (identical to shared/replay.js) BEFORE handing control to the human.
    // The prefix is NOT captured into replayMoves (it is part of the puzzle definition, re-derived
    // from seed+setup), so only the player's own solving moves are recorded/scored.
    if (Array.isArray(setupMoves) && setupMoves.length > 0) {
      this.applySetupMoves(setupMoves);
    }
    return this.emit(
      this.tutorial
        ? "가이드 플레이가 시작되었습니다. 안내를 따라 첫 턴을 진행해 보세요."
        : this.daily
          ? `오늘의 챌린지 #${this.daily.number}이 시작되었습니다. 모두에게 같은 보드와 손패가 주어집니다.`
          : "오프라인 솔로 모드가 시작되었습니다. 서버 없이 이 브라우저에서 봇과 1대1로 진행합니다."
    );
  }

  // Apply a deterministic puzzle setup prefix (same move shape as a replay move) through the
  // seeded engine, resolving each move's follow-up discard/draw exactly as a live/replay turn.
  // Advances the game to the curated puzzle position. Stops early on any illegal move (a valid
  // checked-in puzzle never hits this). These moves are intentionally NOT recorded into
  // replayMoves — the puzzle is reproduced from seed+setup, and only the player's solving moves
  // count toward the replay/par.
  applySetupMoves(setupMoves) {
    for (const move of setupMoves) {
      if (this.room.game.phase !== "playing") break;
      const current = getCurrentPlayer(this.room.game);
      if (!current) break;
      const seatIndex = current.seatIndex;
      let ok = false;
      if (move?.type === "play") {
        ok = playCard(this.room.game, seatIndex, move.cardId, move.targetCellId, this.rng).ok;
      } else if (move?.type === "discard_dead") {
        ok = discardDeadCard(this.room.game, seatIndex, move.cardId, this.rng).ok;
      }
      if (!ok) break;
      const pending = this.room.game.pendingStep;
      if (pending?.seatIndex === seatIndex) {
        if (pending.type === "discard") discardPendingCard(this.room.game, seatIndex);
        if (this.room.game.pendingStep?.type === "draw") drawReplacementCard(this.room.game, seatIndex, this.rng);
      }
    }
  }

  // Strategic hint for the human seat: the SMART bot's recommended action from the real
  // local game state (full board + the player's actual hand). Read-only — it never mutates
  // the game. Returns null off the player's turn or when no move exists. The client only
  // surfaces this in local solo/daily/tutorial, where it holds the full state the bot needs.
  suggestMove() {
    if (!this.room || this.room.phase !== "playing" || this.room.game?.phase !== "playing") {
      return null;
    }
    const current = getCurrentPlayer(this.room.game);
    if (!current || current.seatIndex !== 0) {
      return null;
    }
    const action = chooseBotAction(this.room.game, current, BOT_DIFFICULTIES.smart);
    if (!action) {
      return null;
    }
    return { type: action.type, cardId: action.cardId, targetCellId: action.targetCellId };
  }

  // Read-only teaching companion to suggestMove(): return the recommended action PLUS an
  // explanation ({ ko, en, tags }) of WHY the engine likes it, derived from concrete board
  // facts by shared/analysis.js. i18n keys only (copy lives in client/i18n.js). null off-turn.
  suggestMoveExplained() {
    const suggestion = this.suggestMove();
    if (!suggestion) {
      return null;
    }
    const current = getCurrentPlayer(this.room.game);
    if (!current) {
      return { suggestion, explanation: null };
    }
    const move = {
      type: "play_card",
      cardId: suggestion.cardId,
      targetCellId: suggestion.targetCellId ?? null,
    };
    const explanation = suggestion.type === "discard_dead" ? null : explainMove(this.room.game, current, move);
    return { suggestion, explanation };
  }

  snapshot(systemMessage = "") {
    const room = this.room;
    if (!room) return null;
    return {
      type: "room_snapshot",
      localMode: true,
      roomCode: room.code,
      phase: room.phase,
      systemMessage,
      yourSessionId: room.seats[0].sessionId,
      yourRole: "player",
      yourSeatIndex: 0,
      allSeatsFilled: true,
      teamSize: 1,
      requiredPlayers: 2,
      occupiedSeats: 2,
      spectatorCount: 0,
      spectators: [],
      allowSpectators: false,
      botThinkingSeatIndex: room.botThinkingSeatIndex,
      botDifficulty: room.botDifficulty,
      dailyChallenge: room.dailyChallenge ?? null,
      rematchMode: room.rematchMode,
      rematchVoteSeatIndexes: [],
      rematchRequiredVotes: 1,
      matchHistory: this.matchHistory,
      chatMessages: room.chatMessages,
      seats: makeSeatSummary(room.seats),
      game: room.game ? serializeViewerGame(room.game, 0) : null,
    };
  }

  emit(systemMessage = "") {
    const snapshot = this.snapshot(systemMessage);
    if (snapshot && this.onSnapshot) {
      this.onSnapshot(snapshot);
    }
    return snapshot;
  }

  handle(payload) {
    if (!this.room) {
      return this.start();
    }
    switch (payload?.type) {
      case "play_card":
        return this.playCard(payload);
      case "discard_dead":
        return this.discardDead(payload);
      case "discard_to_pile":
        return this.discardToPile();
      case "draw_from_deck":
        return this.drawFromDeck();
      case "rematch":
        return this.rematch();
      case "set_bot_difficulty":
        return this.setBotDifficulty(payload.difficulty);
      case "send_chat":
        return this.sendChat(payload.text);
      default:
        return this.emit("오프라인 솔로 모드에서는 이 작업을 사용할 수 없습니다.");
    }
  }

  recordReplayMove(move) {
    // Cap so a pathological game can never grow the list without bound. A capped list can no
    // longer reproduce the game, so the finished match then carries no replay at all.
    if (this.replayMoves.length >= MAX_REPLAY_MOVES) {
      this.replayTruncated = true;
      return;
    }
    this.replayMoves.push(move);
  }

  playCard(payload) {
    const result = playCard(this.room.game, 0, payload.cardId, payload.targetCellId, this.rng);
    if (!result.ok) return this.emit(result.error);
    this.recordReplayMove({ type: "play", cardId: payload.cardId, targetCellId: payload.targetCellId });
    return this.emit();
  }

  discardDead(payload) {
    const result = discardDeadCard(this.room.game, 0, payload.cardId, this.rng);
    if (!result.ok) return this.emit(result.error);
    this.recordReplayMove({ type: "discard_dead", cardId: payload.cardId, targetCellId: null });
    return this.emit();
  }

  discardToPile() {
    const result = discardPendingCard(this.room.game, 0);
    if (!result.ok) return this.emit(result.error);
    return this.emit();
  }

  drawFromDeck() {
    const result = drawReplacementCard(this.room.game, 0, this.rng);
    if (!result.ok) return this.emit(result.error);
    this.markFinishedIfNeeded();
    const snapshot = this.emit();
    this.processBotTurn();
    return snapshot;
  }

  rematch() {
    if (this.room.game?.phase !== "finished") {
      return this.emit("게임이 끝난 뒤에 리매치를 시작할 수 있습니다.");
    }
    const name = this.room.seats[0].name;
    const sessionId = this.room.seats[0].sessionId;
    const difficulty = this.room.botDifficulty;
    // A daily rematch is a retry of the same dated puzzle (same seed → same board and
    // hands), not a fresh random game; the result freeze in shared/daily.js keeps the
    // first completion as the record. A tutorial rematch stays a stats-excluded practice
    // run on the same scripted board.
    // A puzzle/mode rematch replays the same curated setup (same seed → same board, hands, and
    // setup prefix) so a retry is the identical position; the mode metadata is preserved too.
    return this.start({
      name,
      sessionId,
      difficulty,
      seed: this.seed,
      daily: this.daily,
      tutorial: this.tutorial,
      setupMoves: this.mode?.setupMoves ?? null,
      mode: this.mode,
    });
  }

  setBotDifficulty(difficulty) {
    if (this.room.dailyChallenge) {
      return this.emit("데일리 챌린지에서는 모두가 같은 조건으로 플레이하도록 AI 난이도가 SMART로 고정됩니다.");
    }
    this.room.botDifficulty = normalizeBotDifficulty(difficulty);
    return this.emit(`AI 모드를 ${this.room.botDifficulty.toUpperCase()}로 변경했습니다.`);
  }

  sendChat(text) {
    const cleanText = String(text || "").trim().slice(0, 140);
    if (!cleanText) return this.snapshot();
    this.room.chatMessages = [
      ...this.room.chatMessages,
      { author: this.room.seats[0].name, text: cleanText, createdAt: new Date().toISOString() },
    ].slice(-50);
    return this.emit();
  }

  processBotTurn() {
    if (!this.room || this.room.phase !== "playing" || this.room.game?.phase !== "playing" || this.botTimer != null) return;
    const current = getCurrentPlayer(this.room.game);
    const seat = this.room.seats.find((entry) => entry.seatIndex === current?.seatIndex);
    if (!seat?.isBot) {
      this.room.botThinkingSeatIndex = null;
      return;
    }
    this.room.botThinkingSeatIndex = seat.seatIndex;
    this.emit(`${seat.name}${subjectParticle(seat.name)} 다음 수를 고르는 중입니다.`);
    this.botTimer = BOT_TIMER_PENDING;
    const timerId = this.timerApi.setTimeout?.(() => this.takeBotTurn(seat.seatIndex), this.botDelayMs);
    if (this.botTimer === BOT_TIMER_PENDING) {
      this.botTimer = timerId ?? null;
    }
  }

  takeBotTurn(seatIndex) {
    this.botTimer = null;
    if (!this.room || this.room.phase !== "playing" || this.room.game?.phase !== "playing") return;
    const current = getCurrentPlayer(this.room.game);
    if (!current || current.seatIndex !== seatIndex) return;
    const token = this.botTurnToken;
    let action;
    try {
      action = this.chooseAction(this.room.game, current, this.room.botDifficulty);
    } catch {
      action = chooseBotAction(this.room.game, current, this.room.botDifficulty);
    }
    if (action && typeof action.then === "function") {
      // Hold the turn (processBotTurn checks botTimer) until the search answers.
      this.botTimer = BOT_TIMER_PENDING;
      action.then(
        (result) => this.resumeBotTurn(seatIndex, token, result),
        // The worker failed: search here instead so the game never stalls.
        () => this.resumeBotTurn(seatIndex, token, null, true)
      );
      return;
    }
    this.applyBotAction(seatIndex, action);
  }

  resumeBotTurn(seatIndex, token, action, searchHere = false) {
    if (token !== this.botTurnToken) return;
    this.botTimer = null;
    if (!this.room || this.room.phase !== "playing" || this.room.game?.phase !== "playing") return;
    const current = getCurrentPlayer(this.room.game);
    if (current?.seatIndex !== seatIndex) return;
    this.applyBotAction(seatIndex, searchHere ? chooseBotAction(this.room.game, current, this.room.botDifficulty) : action);
  }

  applyBotAction(seatIndex, action) {
    const current = getCurrentPlayer(this.room.game);
    let moved = false;
    if (action?.type === "play_card") {
      moved = playCard(this.room.game, current.seatIndex, action.cardId, action.targetCellId, this.rng).ok;
      if (moved) this.recordReplayMove({ type: "play", cardId: action.cardId, targetCellId: action.targetCellId });
    } else if (action?.type === "discard_dead") {
      moved = discardDeadCard(this.room.game, current.seatIndex, action.cardId, this.rng).ok;
      if (moved) this.recordReplayMove({ type: "discard_dead", cardId: action.cardId, targetCellId: null });
    }
    if (moved) {
      moved = this.finishPendingTurn(seatIndex);
    }
    this.room.botThinkingSeatIndex = null;
    this.markFinishedIfNeeded();
    const next = getCurrentPlayer(this.room.game);
    const message =
      this.room.game?.phase === "finished" && this.room.game.winner
        ? `${TEAM_META[this.room.game.winner].name} 승리! 리매치를 시작할 수 있습니다.`
        : next?.seatIndex === 0
          ? `${this.room.seats[0].name}님 차례입니다.`
          : "";
    this.emit(message);
    this.processBotTurn();
  }

  finishPendingTurn(seatIndex) {
    const pending = this.room.game?.pendingStep;
    if (!pending || pending.seatIndex !== seatIndex) return true;
    if (pending.type === "discard" && !discardPendingCard(this.room.game, seatIndex).ok) return false;
    if (this.room.game.pendingStep?.type === "draw" && !drawReplacementCard(this.room.game, seatIndex, this.rng).ok) return false;
    return true;
  }

  markFinishedIfNeeded() {
    if (this.room.game?.phase !== "finished") return false;
    const wasFinished = this.room.phase === "finished";
    this.room.phase = "finished";
    if (!wasFinished && this.room.game.winner) {
      const matchNumber = this.room.game.matchNumber || this.room.matchNumber;
      if (this.lastRecordedMatchNumber !== matchNumber) {
        const finishedAt = new Date().toISOString();
        // A completed match carries its full replay record so the client can offer to save
        // it without re-deriving anything. Reproducible offline via shared/replay.js.
        const replay = this.replayTruncated
          ? null
          : buildReplayRecord({
              seed: this.seed,
              difficulty: this.room.botDifficulty,
              daily: this.room.dailyChallenge ?? null,
              tutorial: this.room.tutorialMode === true,
              setupMoves: this.mode?.setupMoves ?? [],
              moves: this.replayMoves,
              winner: this.room.game.winner,
              finishedAt,
            });
        this.matchHistory = [
          {
            matchNumber,
            winner: this.room.game.winner,
            winnerName: TEAM_META[this.room.game.winner].name,
            scores: { A: this.room.game.teamScores.A, B: this.room.game.teamScores.B },
            finishedAt,
            durationMs: Date.now() - this.room.matchStartedAt,
            testMode: "local-solo",
            botDifficulty: this.room.botDifficulty,
            daily: this.room.dailyChallenge ?? null,
            tutorial: this.room.tutorialMode === true,
            mode: this.room.mode ?? null,
            replay,
          },
          ...this.matchHistory,
        ].slice(0, 12);
        this.lastRecordedMatchNumber = matchNumber;
      }
    }
    return true;
  }
}
