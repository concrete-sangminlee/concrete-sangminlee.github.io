// Module Web Worker that runs the bot search off the main thread. The top difficulty tiers
// search for up to a second or more per move on a phone; on the main thread that froze the
// page (no animation, no input, the "thinking" timer stuck). The search is the same
// deterministic code, so a seeded game picks the same moves here as in Node.
import { chooseBotAction } from "../shared/bot-ai.js";

self.addEventListener("message", (event) => {
  const { id, game, seatIndex, difficulty } = event.data || {};
  try {
    const player = game.players.find((entry) => entry.seatIndex === seatIndex);
    self.postMessage({ id, action: chooseBotAction(game, player, difficulty) });
  } catch (error) {
    self.postMessage({ id, error: String(error?.message || error) });
  }
});
