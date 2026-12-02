// English display text for ENGINE / SERVER / RUNTIME messages. Those messages are authored in
// Korean at their source (shared/game-core.js log lines and action errors, shared/local-solo.js
// system messages, server.js / server-message-router.js errors and broadcasts) and their node
// tests assert that copy, so they stay Korean on the wire. app.js maps them for display only
// when the English locale is active: the game log, the systemMessage / server-error flash and
// toast, the history list and chat feedback (never user chat text).
//
// Pure module: no DOM, no i18n import, no state. Each template is a Korean pattern with
// {placeholders}; it compiles to an anchored regex, and the English side is filled from the
// captures (names and team labels are mapped too). Unknown text is returned unchanged.
// SAST: string-only (no HTML sinks, no eval).

// Names the runtime / server generate (not user-entered): the solo bot, default names and the
// multiplayer test bots. User-entered names pass through untouched.
const NAME_MAP = new Map([
  ["코발트 봇", "Cobalt Bot"],
  ["플레이어", "Player"],
  ["관전자", "Spectator"],
  ["첫 플레이어", "The first player"],
]);

export function localizeName(name) {
  const value = String(name ?? "");
  if (NAME_MAP.has(value)) return NAME_MAP.get(value);
  const bot = value.match(/^(루비|코발트) Bot (\d+)$/);
  if (bot) return `${bot[1] === "루비" ? "Ruby" : "Cobalt"} Bot ${bot[2]}`;
  const spectator = value.match(/^관전자 ?(\d+)$/);
  if (spectator) return `Spectator ${spectator[1]}`;
  return value;
}

// Team labels inside messages: the engine's TEAM_META names ("Team Ruby") follow the UI's
// English team label ("Ruby team"); Korean labels map the same way.
const TEAM_MAP = new Map([
  ["Team Ruby", "Ruby team"],
  ["Team Cobalt", "Cobalt team"],
  ["루비 팀", "Ruby team"],
  ["코발트 팀", "Cobalt team"],
  ["루비", "Ruby"],
  ["코발트", "Cobalt"],
]);

function localizeTeam(team) {
  return TEAM_MAP.get(team) ?? team;
}

// Placeholder capture patterns (everything else is lazy "any text").
const CAPTURE = {
  card: "(\\S+?)",
  cell: "(\\S+?)",
  mode: "(\\S+?)",
  code: "([A-Za-z0-9]+)",
  n: "(\\d+)",
  r: "(\\d+)",
  c: "(\\d+)",
  size: "(\\d+)",
  votes: "(\\d+)",
  required: "(\\d+)",
};

const plural = (n, one, many) => (String(n) === "1" ? one : many);

// [korean template, english template | (values) => english]. Order: more specific first.
export const ENGINE_TEXT_TEMPLATES = [
  // shared/game-core.js — log lines
  ["새 게임을 시작했습니다. {name}님부터 진행합니다.", "New game started. {name} goes first."],
  // Older wording, still sent by a server deployed before the 2026-12-02 engine log changes.
  ["새 멀티플레이 게임을 시작했습니다. 플레이어 1부터 진행합니다.", "New game started. Player 1 goes first."],
  ["버림 더미를 섞어 새 덱을 만들었습니다.", "Shuffled the discard pile into a new deck."],
  ["{team} 승리! 시퀀스 {n}개를 완성했습니다.", (v) => `${v.team} wins with ${v.n} ${plural(v.n, "sequence", "sequences")}!`],
  ["{team} 승리! {n}개의 시퀀스를 완성했습니다.", (v) => `${v.team} wins with ${v.n} ${plural(v.n, "sequence", "sequences")}!`],
  ["{name}님이 {card} 카드를 버림 더미에 내려놓았습니다. 덱에서 새 카드를 뽑으세요.", "{name} put {card} on the discard pile. Draw a new card from the deck."],
  ["{name}님이 {card} 카드를 버림 더미에 내려놓았습니다.", "{name} put {card} on the discard pile."],
  ["{name}님이 덱에서 새 카드를 뽑았습니다.", "{name} drew a new card from the deck."],
  ["{name}님이 뽑을 카드 없이 턴을 마쳤습니다.", "{name} ended the turn with no card left to draw."],
  ["{name}님이 죽은 카드 {card}를 정리했습니다.", "{name} cleared the dead card {card}."],
  ["{name}님이 {card}로 {team} 칩을 제거했습니다.", "{name} removed a {team} chip with {card}."],
  [
    "{name}님이 {card}로 {cell} ({r},{c}) 칸에 칩을 놓았습니다. {team}이 시퀀스 {n}개를 완성했습니다.",
    (v) =>
      `${v.name} placed a chip on ${v.cell} (${v.r},${v.c}) with ${v.card}. ${v.team} completed ${plural(v.n, "a sequence", `${v.n} sequences`)}.`,
  ],
  ["{name}님이 {card}로 {cell} ({r},{c}) 칸에 칩을 놓았습니다.", "{name} placed a chip on {cell} ({r},{c}) with {card}."],
  // shared/game-core.js — action errors (surfaced through systemMessage / server errors)
  ["게임이 진행 중이 아닙니다.", "No game is in progress."],
  ["버림 더미에 내려놓을 카드가 없습니다.", "There's no card to put on the discard pile."],
  ["현재 차례 플레이어만 카드를 내려놓을 수 있습니다.", "Only the current player can put a card down."],
  ["손패에서 내려놓을 카드를 찾을 수 없습니다.", "Couldn't find that card in your hand."],
  ["카드를 버림 더미에 내려놓지 못했습니다.", "Couldn't put the card on the discard pile."],
  ["덱에서 뽑을 순서가 아닙니다.", "It's not time to draw from the deck."],
  ["현재 차례 플레이어만 덱에서 카드를 뽑을 수 있습니다.", "Only the current player can draw from the deck."],
  ["플레이어 정보를 찾을 수 없습니다.", "Player info not found."],
  ["먼저 버림 더미와 덱을 클릭해 현재 턴을 정리하세요.", "First click the discard pile and the deck to finish the current turn."],
  ["현재 차례 플레이어만 행동할 수 있습니다.", "Only the current player can act."],
  ["손패에서 카드를 찾을 수 없습니다.", "Couldn't find that card in your hand."],
  ["일반 카드만 죽은 카드 버리기를 사용할 수 있습니다.", "Only normal cards can be discarded as dead cards."],
  ["놓을 수 있는 칸이 있어 죽은 카드로 버릴 수 없습니다.", "This card still has an open cell, so it isn't dead."],
  ["그 칸에는 해당 카드를 사용할 수 없습니다.", "That card can't be played on that cell."],
  // shared/local-solo.js — system messages (server.js broadcasts the shared ones too)
  ["가이드 플레이가 시작되었습니다. 안내를 따라 첫 턴을 진행해 보세요.", "Guided play started. Follow the guide through your first turn."],
  ["오늘의 챌린지 #{n}이 시작되었습니다. 모두에게 같은 보드와 손패가 주어집니다.", "Daily challenge #{n} started. Everyone gets the same board and hand."],
  ["오프라인 솔로 모드가 시작되었습니다. 서버 없이 이 브라우저에서 봇과 1대1로 진행합니다.", "Offline solo started. You play 1v1 against a bot in this browser, no server needed."],
  ["오프라인 솔로 모드에서는 이 작업을 사용할 수 없습니다.", "That action isn't available in offline solo."],
  ["게임이 끝난 뒤에 리매치를 시작할 수 있습니다.", "You can start a rematch once the game ends."],
  ["데일리 챌린지에서는 모두가 같은 조건으로 플레이하도록 AI 난이도가 SMART로 고정됩니다.", "The daily challenge fixes the AI at SMART so everyone plays under the same conditions."],
  ["AI 모드를 {mode}로 변경했습니다.", "AI mode changed to {mode}."],
  ["{name}이 다음 수를 고르는 중입니다.", "{name} is picking the next move."],
  ["{name}가 다음 수를 고르는 중입니다.", "{name} is picking the next move."],
  ["{team} 승리! 리매치를 시작할 수 있습니다.", "{team} wins! You can start a rematch."],
  ["{name}님 차례입니다.", "It's {name}'s turn."],
  // server.js / server-message-router.js — errors and broadcasts
  ["지금은 대전 방을 만들 수 없습니다. 잠시 후 자동으로 다시 시도합니다.", "Can't create a match room right now. Retrying automatically shortly."],
  ["이미 방에 있습니다. 대전 대기열에 들어가려면 먼저 방에서 나가세요.", "You're already in a room. Leave it first to join the match queue."],
  ["이름은 1~40자 사이로 입력하세요.", "Enter a name of 1–40 characters."],
  ["방이 오랫동안 비어 있어 자동으로 닫혔습니다. 새 방을 만들거나 다시 입장하세요.", "The room sat empty for a long time and closed automatically. Create a new room or join again."],
  ["장시간 활동이 없어 진행 중이던 방이 자동으로 정리되었습니다. 새 방을 시작하세요.", "The room was cleaned up after a long period of inactivity. Start a new room."],
  ["{name}이 테스트 모드에서 유효한 수가 없어 턴을 넘겼습니다.", "{name} had no valid move in test mode and passed the turn."],
  ["{n}명 입장이 완료되어 {size}대{size} 게임을 시작했습니다.", "All {n} players are in. The {size}v{size} game has started."],
  ["같은 브라우저의 다른 탭에서 이 좌석을 이어받았습니다. 이 탭은 곧 끊어집니다.", "Another tab in this browser took over this seat. This tab will disconnect shortly."],
  ["존재하지 않는 방 코드입니다.", "That room code doesn't exist."],
  ["이 방은 현재 관전 입장이 닫혀 있습니다.", "Spectating is closed for this room right now."],
  ["{name}님이 기록이 남아 있는 방을 관전자로 열었습니다.", "{name} opened a room with saved history as a spectator."],
  ["{name}님이 관전자로 다시 연결되었습니다.", "{name} reconnected as a spectator."],
  ["{name}님이 관전자로 입장했습니다.", "{name} joined as a spectator."],
  ["방이 가득 찼고 관전 입장이 닫혀 있습니다.", "The room is full and spectating is closed."],
  ["방에 입장하지 못했습니다.", "Couldn't join the room."],
  ["{name}님이 저장된 경기 기록을 불러와 {n}번 좌석에 입장했습니다.", "{name} took seat {n} with the saved match history."],
  ["{name}님이 {n}번 좌석에 입장했습니다.", "{name} took seat {n}."],
  ["방에서 나갔습니다.", "You left the room."],
  ["방에서 나가려면 먼저 입장하세요.", "Join a room before leaving it."],
  ["게임 진행 중에는 방을 나갈 수 없습니다.", "You can't leave the room during a game."],
  ["이미 방에서 나갔거나, 다른 탭에서 세션이 회수되었습니다.", "You already left the room, or another tab reclaimed the session."],
  ["{name}님이 방을 나갔습니다.", "{name} left the room."],
  ["{name}님이 관전에서 나갔습니다.", "{name} stopped watching."],
  ["{name}님이 관전을 종료했습니다.", "{name} stopped spectating."],
  ["진행 중인 게임 방에 먼저 입장하세요.", "Join a room with a game in progress first."],
  ["관전자는 카드를 낼 수 없습니다.", "Spectators can't play cards."],
  ["관전자는 카드를 버릴 수 없습니다.", "Spectators can't discard cards."],
  ["관전자는 카드를 내려놓을 수 없습니다.", "Spectators can't put cards down."],
  ["관전자는 덱에서 카드를 뽑을 수 없습니다.", "Spectators can't draw from the deck."],
  ["방에 먼저 입장하세요.", "Join a room first."],
  ["채팅이 너무 빠릅니다. 잠시 후 다시 입력하세요.", "You're chatting too fast. Try again in a moment."],
  ["같은 메시지를 바로 연속으로 보낼 수 없습니다.", "You can't send the same message twice in a row."],
  ["리매치할 게임 방에 먼저 입장하세요.", "Join the game room first to rematch."],
  ["관전자는 리매치 투표를 할 수 없습니다.", "Spectators can't vote for a rematch."],
  ["게임이 끝난 뒤에 리매치 투표를 할 수 있습니다.", "You can vote for a rematch once the game ends."],
  ["방장 시작 모드에서는 방장만 리매치를 시작할 수 있습니다.", "In host-start mode, only the host can start a rematch."],
  ["방장이 같은 좌석으로 리매치를 시작했습니다.", "The host started a rematch with the same seats."],
  ["모든 플레이어가 리매치에 동의했습니다. 같은 좌석으로 새 판을 시작합니다.", "Everyone agreed to a rematch. Starting a new game with the same seats."],
  ["빈 좌석이 있어 대기실로 돌아갑니다. 인원이 다 모이면 자동으로 시작합니다.", "A seat is empty, so the room goes back to the lobby. The game starts by itself once everyone is in."],
  ["관전 인원이 가득 찼습니다.", "The spectator spots are full."],
  ["{name}님이 다른 방으로 이동했습니다.", "{name} moved to another room."],
  ["{name}님이 리매치 동의를 취소했습니다. {votes}/{required}명 동의", "{name} withdrew their rematch vote. {votes}/{required} agreed"],
  ["{name}님이 리매치에 동의했습니다. {votes}/{required}명 동의", "{name} agreed to a rematch. {votes}/{required} agreed"],
  ["AI 모드를 바꾸려면 방에 먼저 입장하세요.", "Join a room first to change the AI mode."],
  ["AI 모드는 방장만 바꿀 수 있습니다.", "Only the host can change the AI mode."],
  ["방 설정을 바꾸려면 방에 먼저 입장하세요.", "Join a room first to change room settings."],
  ["방 설정은 방장만 바꿀 수 있습니다.", "Only the host can change room settings."],
  ["대결 방식은 게임 시작 전 로비에서만 바꿀 수 있습니다.", "The match format can only be changed in the lobby before the game starts."],
  ["이미 {n}명이 입장해 {size}대{size}로 줄일 수 없습니다.", "{n} players have already joined, so the room can't shrink to {size}v{size}."],
  ["변경할 방 설정이 없습니다.", "No room settings to change."],
  ["방장이 경기 기록을 초기화했습니다.", "The host cleared the match history."],
  ["삭제할 경기 기록이 없습니다.", "There's no match history to delete."],
  ["방장만 경기 기록을 초기화할 수 있습니다.", "Only the host can clear the match history."],
  ["요청이 너무 많습니다. 잠시 후 다시 시도하세요.", "Too many requests. Try again shortly."],
  ["알 수 없는 메시지 형식입니다.", "Unknown message format."],
  ["메시지를 처리하지 못했습니다.", "Couldn't process the message."],
  ["{name}님 연결이 끊겼습니다. 같은 브라우저로 다시 접속하면 복구됩니다.", "{name} disconnected. Reconnecting from the same browser restores the seat."],
  ["서버가 업데이트를 반영하기 위해 재시작합니다. 잠시 후 같은 방 코드로 자동 재접속됩니다.", "The server is restarting for an update. You'll reconnect to the same room code automatically."],
  ["현재 방을 만들 수 없습니다. 잠시 후 다시 시도하세요.", "Can't create a room right now. Try again shortly."],
  ["{size}대{size} 방을 만들었습니다. 나머지 {n}명이 입장하면 자동 시작됩니다.", "Created a {size}v{size} room. It starts automatically when the other {n} join."],
  ["방 코드 형식이 올바르지 않습니다.", "The room code format is invalid."],
  ["혼자 테스트 시작은 방장만 시작할 수 있습니다.", "Only the host can start a solo test."],
  ["이미 시작된 방에서는 테스트 시작을 다시 할 수 없습니다.", "A test can't be started again in a room that already started."],
  ["혼자 테스트 모드가 시작되었습니다. 남은 좌석은 자동 플레이 봇으로 채워졌습니다.", "Solo test mode started. The empty seats were filled with bots."],
  ["재접속 정보가 올바르지 않습니다.", "The reconnect info is invalid."],
  ["재접속할 방을 찾지 못했습니다.", "Couldn't find the room to reconnect to."],
  ["{name}님이 다시 연결되었습니다.", "{name} reconnected."],
  ["재접속할 저장된 좌석이나 관전 권한이 없습니다.", "There's no saved seat or spectator access to reconnect to."],
];

// server.js joins room-setting changes into one "방 설정: a, b." broadcast.
export const ROOM_SETTING_CHANGES = [
  ["대결 방식을 {size}대{size}로 바꿨습니다", "match format set to {size}v{size}"],
  ["관전 입장을 열었습니다", "spectating opened"],
  ["새 관전 입장을 닫았습니다", "new spectators closed"],
  ["리매치를 방장 시작으로 바꿨습니다", "rematch set to host starts"],
  ["리매치를 전원 동의로 바꿨습니다", "rematch set to everyone agrees"],
];

function escapeRegex(text) {
  return text.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
}

function compile([ko, en]) {
  const keys = [];
  const body = escapeRegex(ko).replace(/\{(\w+)\}/g, (match, key) => {
    keys.push(key);
    return CAPTURE[key] || "(.+?)";
  });
  return { re: new RegExp(`^${body}$`), keys, en };
}

const COMPILED = ENGINE_TEXT_TEMPLATES.map(compile);
const COMPILED_CHANGES = ROOM_SETTING_CHANGES.map(compile);

function fill(template, values) {
  if (typeof template === "function") return template(values);
  return template.replace(/\{(\w+)\}/g, (match, key) => (key in values ? values[key] : match));
}

function valuesFrom(match, keys) {
  const values = {};
  keys.forEach((key, index) => {
    const raw = match[index + 1];
    values[key] = key === "name" ? localizeName(raw) : key === "team" ? localizeTeam(raw) : raw;
  });
  return values;
}

function translateWith(list, text) {
  for (const { re, keys, en } of list) {
    const match = text.match(re);
    if (match) return fill(en, valuesFrom(match, keys));
  }
  return null;
}

function translateBody(body) {
  const direct = translateWith(COMPILED, body);
  if (direct !== null) return direct;
  const settings = body.match(/^방 설정: (.+)\.$/);
  if (settings) {
    const parts = settings[1].split(", ").map((part) => translateWith(COMPILED_CHANGES, part));
    if (parts.every((part) => part !== null)) return `Room settings: ${parts.join(", ")}.`;
  }
  return null;
}

// game-core / server log lines start with a toLocaleTimeString("ko-KR") stamp such as
// "[오전 09:28] "; English shows "[09:28 AM] ". A digits-only stamp ("[12:34:56] ") is kept.
function localizeStamp(stamp) {
  const match = stamp.match(/^(오전|오후) (\d{1,2}:\d{2}(?::\d{2})?)$/);
  if (!match) return stamp;
  return `${match[2]} ${match[1] === "오전" ? "AM" : "PM"}`;
}

export function localizeEngineText(text) {
  if (typeof text !== "string" || !text) return text;
  const stamped = text.match(/^\[([^\]]{1,24})\] ([\s\S]*)$/);
  const body = stamped ? stamped[2] : text;
  const translated = translateBody(body);
  if (translated === null) return text;
  return stamped ? `[${localizeStamp(stamped[1])}] ${translated}` : translated;
}
