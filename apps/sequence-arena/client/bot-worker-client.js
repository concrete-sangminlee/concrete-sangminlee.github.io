// Script URLs under Trusted Types, and the main-thread side of the bot worker.
//
// The CSP allows exactly one Trusted Types policy name ("sequence-arena-sw-url", named before
// the bot worker existed) and a policy name can only be created once, so the service worker
// registration and the bot worker share this one policy. It can only ever produce the two
// script URLs below, so an injected string cannot redirect either to another script.
const SERVICE_WORKER_URL = "./service-worker.js";
const BOT_WORKER_URL = "./client/bot-worker.js";
const ALLOWED_SCRIPT_URLS = new Set([SERVICE_WORKER_URL, BOT_WORKER_URL]);

let scriptUrlPolicy;

export function trustedScriptURL(url) {
  if (!ALLOWED_SCRIPT_URLS.has(url)) {
    throw new TypeError(`Disallowed script URL: ${url}`);
  }
  if (scriptUrlPolicy === undefined) {
    scriptUrlPolicy = null;
    if (globalThis.trustedTypes && typeof globalThis.trustedTypes.createPolicy === "function") {
      try {
        scriptUrlPolicy = globalThis.trustedTypes.createPolicy("sequence-arena-sw-url", {
          createScriptURL: (input) => {
            if (!ALLOWED_SCRIPT_URLS.has(input)) {
              throw new TypeError(`Disallowed Trusted Types script URL: ${input}`);
            }
            return input;
          },
        });
      } catch {
        // The browser refused the policy (for example a duplicate name). Fall back to the
        // raw string; a CSP that enforces Trusted Types will then reject it, which the
        // callers already handle.
      }
    }
  }
  return scriptUrlPolicy ? scriptUrlPolicy.createScriptURL(url) : url;
}

// Tiers whose search is slow enough to freeze a phone (hundreds of milliseconds to seconds
// per move). The fast tiers stay on the main thread: a worker round trip would cost more
// than their search.
const WORKER_TIERS = new Set(["master", "grandmaster", "legend"]);

// One worker for the bot search and the replay analysis. Returns
//   chooseAction(game, player, difficulty): for LocalSoloRuntime; the slow tiers get a Promise
//     answered by the worker, everything else goes to chooseFallback on the main thread;
//   analyzeReplay(record): always a Promise; on the main thread when the worker is unavailable.
// After the worker fails once (offline with a stale cache, a blocked URL), every call uses the
// fallbacks.
export function createBotWorkerClient({ chooseFallback, analyzeFallback }) {
  let worker = null;
  let broken = typeof Worker !== "function";
  let nextId = 0;
  const pending = new Map();

  function failAll(error) {
    broken = true;
    worker?.terminate();
    worker = null;
    for (const entry of pending.values()) {
      entry.reject(error);
    }
    pending.clear();
  }

  function ensureWorker() {
    if (worker || broken) {
      return worker;
    }
    try {
      worker = new Worker(trustedScriptURL(BOT_WORKER_URL), { type: "module" });
    } catch {
      broken = true;
      return null;
    }
    worker.addEventListener("message", (event) => {
      const { id, result, error } = event.data || {};
      const entry = pending.get(id);
      if (!entry) {
        return;
      }
      pending.delete(id);
      if (error) {
        entry.reject(new Error(error));
      } else {
        entry.resolve(result);
      }
    });
    worker.addEventListener("error", () => failAll(new Error("bot worker failed")));
    return worker;
  }

  function request(message) {
    nextId += 1;
    const id = nextId;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try {
        worker.postMessage({ id, ...message });
      } catch (error) {
        pending.delete(id);
        reject(error);
      }
    });
  }

  return {
    chooseAction(game, player, difficulty) {
      if (!WORKER_TIERS.has(difficulty) || !ensureWorker()) {
        return chooseFallback(game, player, difficulty);
      }
      return request({ kind: "choose", game, seatIndex: player.seatIndex, difficulty });
    },
    analyzeReplay(record) {
      if (!ensureWorker()) {
        return Promise.resolve().then(() => analyzeFallback(record));
      }
      return request({ kind: "analyze", record }).catch(() => analyzeFallback(record));
    },
  };
}
