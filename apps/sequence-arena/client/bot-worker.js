// Module Web Worker for the slow, deterministic computations: the bot search of the top
// tiers and the post-game replay analysis. Both took up to a second or more on a phone; on the
// main thread that froze the page. The code is the same as in Node, so a seeded game picks the
// same moves and an analysis gives the same result here.
import { chooseBotAction } from "../shared/bot-ai.js";
import { analyzeReplay } from "../shared/analysis.js";

self.addEventListener("message", (event) => {
  const { id, kind, game, seatIndex, difficulty, record } = event.data || {};
  try {
    if (kind === "analyze") {
      self.postMessage({ id, result: analyzeReplay(record) });
      return;
    }
    const player = game.players.find((entry) => entry.seatIndex === seatIndex);
    self.postMessage({ id, result: chooseBotAction(game, player, difficulty) });
  } catch (error) {
    self.postMessage({ id, error: String(error?.message || error) });
  }
});
