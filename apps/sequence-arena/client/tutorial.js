// Interactive-tutorial core: the step script and a pure state machine that advances on
// real game-state transitions. No DOM access lives here — app.js owns the coach bubble,
// spotlight classes, and storage; this module answers "which step are we on and when does
// it advance", which is what the node test suite pins.
//
// The guided game is seeded so every player (and the regression suite) sees the identical
// board, hands, and deterministic bot replies. Changing TUTORIAL_SEED invalidates the
// step copy's references to what the player sees — treat it like a wire-format constant.

import { t } from "./i18n.js";

export const TUTORIAL_SEED = "tutorial-v1";

// Each step's copy lives in the i18n catalog (tutorial.step.<id>.title/.body); the getters
// resolve it in the active locale on every read, so the node tests still see Korean text.
function tutorialStep(id, advance, spotlight) {
  return {
    id,
    get title() {
      return t(`tutorial.step.${id}.title`);
    },
    get body() {
      return t(`tutorial.step.${id}.body`);
    },
    advance,
    spotlight,
  };
}

export const TUTORIAL_STEPS = [
  tutorialStep("goal", "manual", "board"),
  tutorialStep("select", "state", "hand"),
  tutorialStep("place", "state", "board"),
  tutorialStep("discard", "state", "discard"),
  tutorialStep("draw", "state", "deck"),
  tutorialStep("bot", "state", null),
  tutorialStep("jacks", "manual", null),
  tutorialStep("free", "manual", null),
];

const STATE_STEP_ORDER = ["select", "place", "discard", "draw", "bot"];

// The first four gameplay milestones are strictly ordered, and their trigger states are
// TRANSIENT (a selection vanishes when the play snapshot clears it; pendingStep moves
// discard → draw → null). A snapshot can therefore prove a step happened without showing
// its trigger state — e.g. the keyboard auto-move selects and plays in one task, so the
// first observed state is already "pending discard" while the machine still waits on
// "card selected". Ranking the state instead of testing only the current step lets
// observe() fast-forward past every milestone the state already implies.
function reachedMilestoneRank(state) {
  if (state?.botThinkingSeatIndex === 1 || state?.currentTurnSeat === 1) return 4; // turn left the player
  if (state?.pendingStep?.type === "draw") return 3; // discard done
  if (state?.pendingStep?.type === "discard") return 2; // chip placed
  if (state?.selectedCard) return 1; // card selected
  return 0;
}

const STEP_REQUIRED_RANK = { select: 1, place: 2, discard: 3, draw: 4 };

function stepAdvances(stepId, state) {
  if (stepId === "bot") {
    // The bot step ends on a RESTING state (player's turn, nothing pending) which
    // persists until the player acts, so it cannot be missed and needs no rank logic.
    return state?.currentTurnSeat === 0 && !state?.pendingStep;
  }
  const required = STEP_REQUIRED_RANK[stepId];
  return Number.isFinite(required) && reachedMilestoneRank(state) >= required;
}

export function createTutorialMachine({ onStepChange = null, onComplete = null } = {}) {
  let stepIndex = -1;
  let active = false;

  const api = {
    get active() {
      return active;
    },
    get stepIndex() {
      return stepIndex;
    },
    get step() {
      return active ? TUTORIAL_STEPS[stepIndex] : null;
    },
    start() {
      active = true;
      stepIndex = 0;
      onStepChange?.(TUTORIAL_STEPS[stepIndex], stepIndex);
    },
    next() {
      if (!active) return;
      if (stepIndex >= TUTORIAL_STEPS.length - 1) {
        api.finish("completed");
        return;
      }
      stepIndex += 1;
      onStepChange?.(TUTORIAL_STEPS[stepIndex], stepIndex);
    },
    finish(reason = "completed") {
      if (!active) return;
      active = false;
      stepIndex = -1;
      onComplete?.(reason);
    },
    // Advance through every state-gated step the given snapshot already implies (see
    // reachedMilestoneRank). Looping (instead of advancing once) means a missed
    // intermediate snapshot can never deadlock the script.
    observe(state) {
      if (!active) return;
      let guard = STATE_STEP_ORDER.length + 1;
      while (active && guard > 0) {
        const step = TUTORIAL_STEPS[stepIndex];
        if (!step || step.advance !== "state" || !stepAdvances(step.id, state)) {
          return;
        }
        api.next();
        guard -= 1;
      }
    },
  };
  return api;
}
