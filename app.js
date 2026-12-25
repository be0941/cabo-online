// =========================================
// HILFSFUNKTIONEN & REGELN
// =========================================
function getCardAction(value) {
  if (value === 7 || value === 8) return "Peek";
  if (value === 9 || value === 10) return "Spy";
  if (value === 11 || value === 12) return "Swap";
  return null;
}

function getActionLabel(action) {
  if (action === "Peek") return "Peek (eigene Karte anschauen)";
  if (action === "Spy") return "Spy (gegnerische Karte anschauen)";
  if (action === "Swap") return "Swap (Karten blind tauschen)";
  return action;
}

function createDeck() {
  const deck = [];
  let id = 1;
  for (let v = 1; v <= 12; v++) {
    for (let i = 0; i < 4; i++) deck.push({ id: id++, value: v, action: getCardAction(v) });
  }
  for (let i = 0; i < 2; i++) deck.push({ id: id++, value: 0, action: null });
  for (let i = 0; i < 2; i++) deck.push({ id: id++, value: 13, action: null });
  return shuffle(deck);
}

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function makeRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  for (let i = 0; i < 4; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

function formatPeerError(err) {
  const type = err?.type || "unbekannt";
  if (type === "unavailable-id") return "Dieser Raum-Code ist schon belegt – bitte nochmal auf Erstellen klicken.";
  if (type === "peer-unavailable") return "Raum nicht gefunden. Prüfe den Code oder ob der Host die Seite noch offen hat.";
  if (type === "network") return "Verbindung zum PeerJS-Server unterbrochen (network). Seite ggf. neu laden oder WLAN/Mobilfunk prüfen.";
  if (type === "server-error") return "Der PeerJS-Server ist gerade nicht erreichbar.";
  if (type === "browser-incompatible") return "Dieser Browser unterstützt WebRTC nicht.";
  return `Verbindungsfehler: ${type}`;
}

// =========================================
// GLOBALE VARIABLEN (Netzwerk & UI)
// =========================================
let peer = null;
let isHost = false;
let myId = null;
let roomCode = null;
let hostConn = null;          // für Clients
const clientConns = {};       // für Host: peerId -> DataConnection

let state = null;             // nur auf Host die echte Wahrheit
let viewState = null;         // bereinigte Ansicht für diesen Client

// Lokale UI-Auswahl
let selectedOwnIndices = new Set();
let swapOwnIndex = null;
let tempReveal = null;        // { targetId, index, value, action, timer }

const $ = (id) => document.getElementById(id);

function resetPeer() {
  if (hostConn) {
    try { hostConn.close(); } catch (_) {}
    hostConn = null;
  }
  if (peer) {
    try { peer.destroy(); } catch (_) {}
    peer = null;
  }
}

function setLobbyBusy(busy) {
  $("btn-create").disabled = busy;
  $("btn-join").disabled = busy;
}

// Raum-Link aus URL übernehmen
const urlParams = new URLSearchParams(window.location.search);
if (urlParams.get("room")) {
  $("room-code-input").value = urlParams.get("room").toUpperCase();
  $("lobby-status").textContent = "Raum-Code aus Link übernommen. Gib deinen Namen ein und tippe auf Beitreten.";
}

// =========================================
// LOBBY-EVENTS
// =========================================
$("btn-create").onclick = () => {
  const name = $("player-name").value.trim() || "Host";
  resetPeer();
  setLobbyBusy(true);

  roomCode = makeRoomCode();
  isHost = true;
  $("lobby-status").textContent = "Erstelle Raum …";

  peer = new Peer("cabo-" + roomCode);

  peer.on("open", (id) => {
    myId = id;
    setLobbyBusy(false);
    state = {
      phase: "lobby",
      players: [{ id: myId, name, score: 0, cards: [], peeked: [] }],
      deck: [],
      discard: [],
      turnIndex: 0,
      turnStep: "choose",
      drawnCard: null,
      caboCallerId: null,
      turnsLeftAfterCabo: null,
      roundNumber: 0,
      lastStarterId: null,
      log: [],
      roundResult: null,
      gameOver: false,
    };
    showRoomUI();
    broadcastState();
  });

  peer.on("connection", (conn) => {
    conn.on("data", (msg) => handleHostMessage(conn, msg));
    conn.on("close", () => {
      delete clientConns[conn.peer];
    });
  });

  peer.on("disconnected", () => {
    $("lobby-status").textContent = "Verbindung kurz weg – versuche Reconnect …";
    try { peer.reconnect(); } catch (_) {}
  });

  peer.on("error", (err) => {
    setLobbyBusy(false);
    $("lobby-status").textContent = formatPeerError(err);
  });
};

$("btn-join").onclick = () => {
  const name = $("player-name").value.trim() || "Spieler";
  const code = $("room-code-input").value.trim().toUpperCase();
  if (!code) {
    $("lobby-status").textContent = "Bitte zuerst einen Raum-Code eingeben.";
    return;
  }

  resetPeer();
  setLobbyBusy(true);
  roomCode = code;
  isHost = false;
  $("lobby-status").textContent = `Verbinde mit Server für Raum ${roomCode} …`;

  peer = new Peer();

  let opened = false;
  const connectTimeout = setTimeout(() => {
    if (!opened) {
      setLobbyBusy(false);
      $("lobby-status").textContent = "Zeitüberschreitung beim Verbinden. Bitte nochmal versuchen.";
    }
  }, 10000);

  peer.on("open", (id) => {
    myId = id;
    $("lobby-status").textContent = `Verbunden! Trete Raum ${roomCode} bei …`;
    hostConn = peer.connect("cabo-" + roomCode, { reliable: true });

    hostConn.on("open", () => {
      opened = true;
      clearTimeout(connectTimeout);
      setLobbyBusy(false);
      hostConn.send({ type: "JOIN", name });
      showRoomUI();
    });

    hostConn.on("data", (msg) => {
      if (msg.type === "STATE") {
        viewState = msg.state;
        render();
      } else if (msg.type === "REVEAL") {
        showTempReveal(msg.targetId, msg.index, msg.value, msg.action);
      }
    });

    hostConn.on("close", () => {
      $("lobby-status").textContent = "Verbindung zum Host wurde getrennt.";
    });

    hostConn.on("error", (err) => {
      clearTimeout(connectTimeout);
      setLobbyBusy(false);
      $("lobby-status").textContent = formatPeerError(err);
    });
  });

  peer.on("disconnected", () => {
    $("lobby-status").textContent = "Verbindung kurz weg – versuche Reconnect …";
    try { peer.reconnect(); } catch (_) {}
  });

  peer.on("error", (err) => {
    clearTimeout(connectTimeout);
    setLobbyBusy(false);
    $("lobby-status").textContent = formatPeerError(err);
  });
};

$("btn-copy").onclick = () => {
  navigator.clipboard?.writeText($("share-link").value);
  $("btn-copy").textContent = "Kopiert!";
  setTimeout(() => ($("btn-copy").textContent = "Kopieren"), 1500);
};

$("btn-start").onclick = () => sendAction({ type: "START_GAME" });
$("btn-next-round").onclick = () => sendAction({ type: "NEXT_ROUND" });

function showRoomUI() {
  $("room-info").classList.remove("hidden");
  $("display-room-code").textContent = roomCode;
  const link = `${location.origin}${location.pathname}?room=${roomCode}`;
  $("share-link").value = link;
  $("lobby-status").textContent = isHost ? "Warte auf Mitspieler …" : "Mit Raum verbunden! Warte auf Spielstart …";
}

function sendAction(action) {
  if (isHost) {
    processAction(myId, action);
  } else if (hostConn && hostConn.open) {
    hostConn.send({ type: "ACTION", action });
  } else {
    $("turn-banner").textContent = "Keine Verbindung zum Host.";
  }
}

function showTempReveal(targetId, index, value, action) {
  if (tempReveal?.timer) clearTimeout(tempReveal.timer);
  tempReveal = {
    targetId,
    index,
    value,
    action,
    timer: setTimeout(() => {
      tempReveal = null;
      render();
    }, 4500),
  };
  render();
}

// =========================================
// HOST-LOGIK (SPIELREGELN)
// =========================================
function handleHostMessage(conn, msg) {
  if (msg.type === "JOIN") {
    if (state.phase !== "lobby") return;
    clientConns[conn.peer] = conn;
    if (!state.players.some((p) => p.id === conn.peer)) {
      state.players.push({ id: conn.peer, name: msg.name.slice(0, 16), score: 0, cards: [], peeked: [] });
    }
    broadcastState();
  } else if (msg.type === "ACTION") {
    processAction(conn.peer, msg.action);
  }
}

function addLog(text) {
  state.log.unshift(text);
  if (state.log.length > 6) state.log.pop();
}

function startRound() {
  state.roundNumber++;
  state.phase = "peek";
  state.deck = createDeck();
  state.discard = [state.deck.pop()];
  state.drawnCard = null;
  state.caboCallerId = null;
  state.turnsLeftAfterCabo = null;
  state.roundResult = null;
  state.turnStep = "choose";

  state.players.forEach((p) => {
    p.cards = [state.deck.pop(), state.deck.pop(), state.deck.pop(), state.deck.pop()];
    p.peeked = [];
  });

  if (state.roundNumber === 1) {
    state.turnIndex = Math.floor(Math.random() * state.players.length);
  } else {
    const idx = state.players.findIndex((p) => p.id === state.lastStarterId);
    state.turnIndex = idx >= 0 ? idx : 0;
  }

  addLog(`Runde ${state.roundNumber} gestartet. Schaut euch jeweils 2 eigene Karten an.`);
  broadcastState();
}

function drawFromDeckEnsure() {
  if (state.deck.length === 0 && state.discard.length > 1) {
    const top = state.discard.pop();
    state.deck = shuffle(state.discard);
    state.discard = [top];
    addLog("Nachziehstapel war leer – Ablage wurde neu gemischt.");
  }
  return state.deck.pop() || null;
}

function sendPrivateReveal(playerId, targetId, index, card) {
  if (!card) return;
  if (playerId === myId) {
    showTempReveal(targetId, index, card.value, card.action);
  } else {
    clientConns[playerId]?.send({
      type: "REVEAL",
      targetId,
      index,
      value: card.value,
      action: card.action,
    });
  }
}

function endTurn() {
  state.drawnCard = null;
  state.turnStep = "choose";

  if (state.caboCallerId) {
    state.turnsLeftAfterCabo--;
    if (state.turnsLeftAfterCabo <= 0) {
      finishRound();
      return;
    }
  }
  state.turnIndex = (state.turnIndex + 1) % state.players.length;
  broadcastState();
}

function finishRound() {
  state.phase = "round_end";
  const sums = state.players.map((p) => {
    const active = p.cards.filter(Boolean);
    const sum = active.reduce((acc, c) => acc + Number(c.value || 0), 0);
    const count12 = active.filter((c) => Number(c.value) === 12).length;
    const count13 = active.filter((c) => Number(c.value) === 13).length;
    return { player: p, sum, kamikaze: count12 >= 2 && count13 >= 2 };
  });

  const kamikazeWinner = sums.find((s) => s.kamikaze);
  let winners = [];
  const roundPoints = {};

  if (kamikazeWinner) {
    winners = [kamikazeWinner.player.id];
    sums.forEach((s) => {
      roundPoints[s.player.id] = s.player.id === kamikazeWinner.player.id ? 0 : 50;
    });
    addLog(`KAMIKAZE durch ${kamikazeWinner.player.name}! Alle anderen erhalten 50 Punkte.`);
  } else {
    const minSum = Math.min(...sums.map((s) => s.sum));
    const tied = sums.filter((s) => s.sum === minSum).map((s) => s.player.id);
    const callerWonTie = state.caboCallerId && tied.includes(state.caboCallerId);

    if (callerWonTie) {
      winners = [state.caboCallerId];
    } else {
      winners = tied;
    }

    // Alle Spieler nehmen ihre tatsächliche Kartensumme mit (kein Nullen für den Gewinner)
    sums.forEach((s) => {
      let pts = s.sum;
      if (state.caboCallerId === s.player.id && !winners.includes(s.player.id)) {
        pts += 5;
      }
      roundPoints[s.player.id] = pts;
    });
  }

  state.players.forEach((p) => {
    p.score += roundPoints[p.id];
    if (p.score === 100) {
      p.score = 50;
      addLog(`${p.name} trifft genau 100 Punkte → zurück auf 50!`);
    }
  });

  if (winners.length === 1) {
    state.lastStarterId = winners[0];
  } else {
    const sorted = [...state.players].sort((a, b) => a.score - b.score);
    state.lastStarterId = sorted[0].id;
  }

  state.roundResult = {
    sums: sums.map((s) => ({ id: s.player.id, name: s.player.name, sum: s.sum, added: roundPoints[s.player.id] })),
    winners,
  };

  if (state.players.some((p) => p.score >= 101)) {
    state.gameOver = true;
    const minScore = Math.min(...state.players.map((p) => p.score));
    const overallWinners = state.players.filter((p) => p.score === minScore).map((p) => p.name);
    addLog(`Spielende! Gewinner: ${overallWinners.join(", ")} (${minScore} Pkt.)`);
  }

  broadcastState();
}

function processAction(playerId, action) {
  const player = state.players.find((p) => p.id === playerId);
  if (!player) return;

  if (action.type === "START_GAME" && playerId === myId && state.players.length >= 2) {
    state.players.forEach((p) => (p.score = 0));
    state.roundNumber = 0;
    state.gameOver = false;
    startRound();
    return;
  }

  if (action.type === "NEXT_ROUND" && playerId === myId && state.phase === "round_end" && !state.gameOver) {
    startRound();
    return;
  }

  // Start-Peek (jeder darf 2 eigene Karten anschauen)
  if (state.phase === "peek" && action.type === "INITIAL_PEEK") {
    const idx = action.index;
    if (player.peeked.length < 2 && !player.peeked.includes(idx) && player.cards[idx]) {
      player.peeked.push(idx);
      sendPrivateReveal(playerId, playerId, idx, player.cards[idx]);
      if (state.players.every((p) => p.peeked.length >= 2)) {
        state.phase = "playing";
        addLog(`Alle haben geschaut. ${state.players[state.turnIndex].name} beginnt!`);
      }
      broadcastState();
    }
    return;
  }

  if (state.phase !== "playing") return;
  const current = state.players[state.turnIndex];
  if (current.id !== playerId) return;

  // Zugoption 1: Ablage ziehen
  if (action.type === "DRAW_DISCARD" && state.turnStep === "choose") {
    const card = state.discard.pop();
    if (!card) return;
    state.drawnCard = card;
    state.turnStep = "after_discard";
    addLog(`${player.name} nimmt eine ${card.value} von der Ablage.`);
    broadcastState();
    return;
  }

  // Zugoption 2: Nachziehstapel ziehen
  if (action.type === "DRAW_DECK" && state.turnStep === "choose") {
    const card = drawFromDeckEnsure();
    if (!card) return;
    state.drawnCard = card;
    state.turnStep = "after_deck";
    addLog(`${player.name} zieht eine Karte vom Nachziehstapel.`);
    broadcastState();
    return;
  }

  // Zugoption 3: CABO ansagen
  if (action.type === "CALL_CABO" && state.turnStep === "choose" && !state.caboCallerId) {
    state.caboCallerId = playerId;
    state.turnsLeftAfterCabo = state.players.length - 1;
    addLog(`${player.name} ruft CABO! Alle anderen haben noch 1 Zug.`);
    state.turnIndex = (state.turnIndex + 1) % state.players.length;
    broadcastState();
    return;
  }

  // Gezogene Karte abwerfen (bei Aktionskarte automatisch Aktion starten)
  if (action.type === "DISCARD_DRAWN" && state.turnStep === "after_deck" && state.drawnCard) {
    const dropped = state.drawnCard;
    state.discard.push(dropped);
    state.drawnCard = null;

    if (dropped.action) {
      if (dropped.action === "Peek") state.turnStep = "action_peek";
      if (dropped.action === "Spy") state.turnStep = "action_spy";
      if (dropped.action === "Swap") state.turnStep = "action_swap_own";
      addLog(`${player.name} wirft eine ${dropped.value} ab und kann ${dropped.action} nutzen.`);
      broadcastState();
      return;
    }

    addLog(`${player.name} wirft eine ${dropped.value} ab.`);
    endTurn();
    return;
  }

  // Aktion überspringen
  if (
    action.type === "SKIP_ACTION" &&
    (state.turnStep === "action_peek" || state.turnStep === "action_spy" || state.turnStep === "action_swap_own")
  ) {
    addLog(`${player.name} verzichtet auf die Kartenaktion.`);
    endTurn();
    return;
  }

  // Eigene Karte(n) ersetzen (1 oder mehrere gleiche)
  if (action.type === "REPLACE_CARDS" && (state.turnStep === "after_deck" || state.turnStep === "after_discard")) {
    const indices = (action.indices || []).filter((i) => player.cards[i] != null);
    if (indices.length === 0 || !state.drawnCard) return;

    const values = indices.map((i) => player.cards[i].value);
    const allEqual = values.every((v) => v === values[0]);

    if (indices.length > 1 && !allEqual) {
      state.discard.push(state.drawnCard);
      addLog(`${player.name} versucht ${indices.length} Karten zu ersetzen – nicht gleich! Gezogene Karte abgeworfen.`);
      endTurn();
      return;
    }

    const removed = indices.map((i) => player.cards[i]);
    state.discard.push(...removed);
    player.cards[indices[0]] = state.drawnCard;
    for (let k = 1; k < indices.length; k++) player.cards[indices[k]] = null;

    addLog(`${player.name} ersetzt ${indices.length} Karte(n) (abgeworfen: ${removed.map((c) => c.value).join(", ")}).`);
    endTurn();
    return;
  }

  // Kartenaktion explizit starten
  if (action.type === "START_ACTION" && state.turnStep === "after_deck" && state.drawnCard?.action) {
    const act = state.drawnCard.action;
    const val = state.drawnCard.value;
    state.discard.push(state.drawnCard);
    state.drawnCard = null;
    if (act === "Peek") state.turnStep = "action_peek";
    if (act === "Spy") state.turnStep = "action_spy";
    if (act === "Swap") state.turnStep = "action_swap_own";
    addLog(`${player.name} wirft eine ${val} ab und nutzt ${act}.`);
    broadcastState();
    return;
  }

  // Aktion: Peek
  if (action.type === "DO_PEEK" && state.turnStep === "action_peek") {
    const card = player.cards[action.index];
    if (!card) return;
    sendPrivateReveal(playerId, playerId, action.index, card);
    addLog(`${player.name} schaut sich eine eigene Karte an.`);
    endTurn();
    return;
  }

  // Aktion: Spy
  if (action.type === "DO_SPY" && state.turnStep === "action_spy") {
    const target = state.players.find((p) => p.id === action.targetId);
    if (!target || target.id === playerId || !target.cards[action.index]) return;
    sendPrivateReveal(playerId, target.id, action.index, target.cards[action.index]);
    addLog(`${player.name} spioniert eine Karte von ${target.name}.`);
    endTurn();
    return;
  }

  // Aktion: Swap
  if (action.type === "DO_SWAP" && state.turnStep === "action_swap_own") {
    const target = state.players.find((p) => p.id === action.targetId);
    if (!target || target.id === playerId) return;
    if (!player.cards[action.ownIndex] || !target.cards[action.targetIndex]) return;

    const tmp = player.cards[action.ownIndex];
    player.cards[action.ownIndex] = target.cards[action.targetIndex];
    target.cards[action.targetIndex] = tmp;
    addLog(`${player.name} tauscht eine Karte mit ${target.name}.`);
    endTurn();
    return;
  }
}

// =========================================
// ZUSTAND AN ALLE SENDEN (gefiltert)
// =========================================
function buildViewFor(viewerId) {
  const isEnd = state.phase === "round_end";
  const isMyTurn = state.players[state.turnIndex]?.id === viewerId;

  return {
    phase: state.phase,
    roundNumber: state.roundNumber,
    deckCount: state.deck.length,
    topDiscard: state.discard[state.discard.length - 1] || null,
    turnPlayerId: state.players[state.turnIndex]?.id || null,
    turnStep: state.turnStep,
    caboCallerId: state.caboCallerId,
    drawnCard: isMyTurn && state.drawnCard ? state.drawnCard : null,
    hasDrawnCard: Boolean(state.drawnCard),
    log: state.log,
    roundResult: state.roundResult,
    gameOver: state.gameOver,
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      score: p.score,
      peekedCount: p.peeked.length,
      cards: p.cards.map((c) => {
        if (!c) return null;
        return isEnd ? { value: c.value, action: c.action } : { hidden: true };
      }),
    })),
  };
}

function broadcastState() {
  viewState = buildViewFor(myId);
  render();
  Object.entries(clientConns).forEach(([peerId, conn]) => {
    if (conn.open) conn.send({ type: "STATE", state: buildViewFor(peerId) });
  });
}

// =========================================
// UI RENDERN
// =========================================
function renderCardEl(card, opts = {}) {
  const el = document.createElement("div");
  if (!card) {
    el.className = "card removed" + (opts.small ? " small" : "");
    return el;
  }
  const revealed = opts.revealValue !== undefined;
  const isFace = !card.hidden || revealed;
  const classes = ["card", isFace ? "face" : "back"];
  if (opts.small) classes.push("small");
  if (opts.clickable) classes.push("clickable");
  if (opts.hint) classes.push("hint-target");
  if (opts.selected) classes.push("selected");
  if (revealed) classes.push("revealed-temp");
  el.className = classes.join(" ");

  if (isFace) {
    const val = revealed ? opts.revealValue : card.value;
    el.innerHTML = `<img src="cards/${val}.jpg" alt="Karte ${val}" />`;
  } else {
    el.innerHTML = `<img src="cards/back.jpg" alt="Verdeckte Karte" />`;
  }

  if (opts.onClick) el.onclick = opts.onClick;
  return el;
}

function render() {
  if (!viewState) return;

  if (viewState.phase === "lobby") {
    $("lobby-view").classList.remove("hidden");
    $("game-view").classList.add("hidden");
    $("player-list").innerHTML = viewState.players.map((p) => `<li>${p.name}</li>`).join("");
    $("btn-start").classList.toggle("hidden", !(isHost && viewState.players.length >= 2));
    return;
  }

  $("lobby-view").classList.add("hidden");
  $("game-view").classList.remove("hidden");

  const me = viewState.players.find((p) => p.id === myId);
  const current = viewState.players.find((p) => p.id === viewState.turnPlayerId);
  const isMyTurn = current?.id === myId;
  const banner = $("turn-banner");
  const myAreaBox = document.querySelector(".my-area");

  banner.classList.remove("my-turn");
  myAreaBox.classList.remove("active-turn");

  if (viewState.phase === "peek") {
    if (me.peekedCount < 2) {
      banner.textContent = `Runde ${viewState.roundNumber}: Klicke noch ${2 - me.peekedCount} eigene Karte(n) zum Anschauen an.`;
      banner.classList.add("my-turn");
    } else {
      banner.textContent = "Warte, bis alle 2 Karten angeschaut haben...";
    }
  } else if (viewState.phase === "round_end") {
    banner.textContent = viewState.gameOver ? "Spiel beendet!" : `Runde ${viewState.roundNumber} beendet!`;
    $("btn-next-round").classList.toggle("hidden", !isHost || viewState.gameOver);
  } else {
    $("btn-next-round").classList.add("hidden");
    const caboNote = viewState.caboCallerId ? " (Letzte Runde nach CABO!)" : "";

    if (isMyTurn) {
      banner.classList.add("my-turn");
      myAreaBox.classList.add("active-turn");
      if (viewState.turnStep === "choose") {
        banner.textContent = `Du bist dran! Entweder eine Karte ziehen oder CABO ansagen.${caboNote}`;
      } else if (viewState.turnStep === "after_deck") {
        banner.textContent = viewState.drawnCard?.action
          ? `Gezogen: ${viewState.drawnCard.value} (${viewState.drawnCard.action}) – eigene Karte(n) ersetzen oder abwerfen.`
          : `Gezogen: ${viewState.drawnCard?.value ?? ""} – eigene Karte(n) auswählen & ersetzen oder abwerfen.`;
      } else if (viewState.turnStep === "after_discard") {
        banner.textContent = `Wähle 1 oder mehrere gleiche eigene Karten aus, um sie durch die ${viewState.drawnCard?.value ?? ""} zu ersetzen.`;
      } else if (viewState.turnStep === "action_peek") {
        banner.textContent = "PEEK: Klicke jetzt eine deiner EIGENEN Karten an, um sie anzuschauen.";
      } else if (viewState.turnStep === "action_spy") {
        banner.textContent = "SPY: Klicke jetzt eine Karte eines GEGNERS an, um sie anzuschauen.";
      } else if (viewState.turnStep === "action_swap_own") {
        banner.textContent =
          swapOwnIndex === null
            ? "SWAP (1/2): Klicke zuerst eine deiner EIGENEN Karten an."
            : "SWAP (2/2): Klicke jetzt die Karte eines GEGNERS an.";
      }
    } else {
      banner.textContent = `${current?.name} ist dran.${caboNote}`;
    }
  }

  // Stapel
  const canDraw = viewState.phase === "playing" && isMyTurn && viewState.turnStep === "choose";

  const deckEl = $("deck-pile");
  deckEl.className = "card back" + (canDraw ? " clickable hint-target" : "");
  deckEl.innerHTML = `<img src="cards/back.jpg" alt="Nachziehen" /><span class="pile-count">${viewState.deckCount}</span>`;
  deckEl.onclick = () => {
    if (canDraw) sendAction({ type: "DRAW_DECK" });
  };

  const discardEl = $("discard-pile");
  if (viewState.topDiscard) {
    discardEl.className = "card face" + (canDraw ? " clickable hint-target" : "");
    discardEl.innerHTML = `<img src="cards/${viewState.topDiscard.value}.jpg" alt="Ablage ${viewState.topDiscard.value}" />`;
    discardEl.onclick = () => {
      if (canDraw) sendAction({ type: "DRAW_DISCARD" });
    };
  } else {
    discardEl.className = "card back";
    discardEl.innerHTML = "";
  }

  // Gezogene Karte
  const drawnArea = $("drawn-area");
  const drawnCardEl = $("drawn-card");
  if (viewState.drawnCard) {
    drawnArea.classList.remove("empty");
    drawnCardEl.innerHTML = `<img src="cards/${viewState.drawnCard.value}.jpg" alt="Gezogen ${viewState.drawnCard.value}" />`;
  } else {
    drawnArea.classList.add("empty");
    drawnCardEl.innerHTML = `<img src="cards/back.jpg" alt="Keine Karte" />`;
  }

  // Gegner
  const oppArea = $("opponents-area");
  oppArea.innerHTML = "";
  viewState.players
    .filter((p) => p.id !== myId)
    .forEach((p) => {
      const box = document.createElement("div");
      box.className = "opponent-box" + (p.id === viewState.turnPlayerId && viewState.phase === "playing" ? " active-turn" : "");
      box.innerHTML = `<div class="opponent-name">${p.name} (${p.score} Pkt.)</div>`;
      const row = document.createElement("div");
      row.className = "card-row";
      p.cards.forEach((c, idx) => {
        const rev = tempReveal && tempReveal.targetId === p.id && tempReveal.index === idx;
        const canSpy = isMyTurn && viewState.turnStep === "action_spy" && c;
        const canSwap = isMyTurn && viewState.turnStep === "action_swap_own" && swapOwnIndex !== null && c;
        row.appendChild(
          renderCardEl(c, {
            small: true,
            revealValue: rev ? tempReveal.value : undefined,
            revealAction: rev ? tempReveal.action : undefined,
            clickable: canSpy || canSwap,
            hint: canSpy || canSwap,
            onClick: () => {
              if (canSpy) sendAction({ type: "DO_SPY", targetId: p.id, index: idx });
              if (canSwap) {
                sendAction({ type: "DO_SWAP", ownIndex: swapOwnIndex, targetId: p.id, targetIndex: idx });
                swapOwnIndex = null;
              }
            },
          })
        );
      });
      box.appendChild(row);
      oppArea.appendChild(box);
    });

  // Eigene Karten
  $("my-score-label").textContent = me.score;
  const myArea = $("my-cards");
  myArea.innerHTML = "";
  me.cards.forEach((c, idx) => {
    const rev = tempReveal && tempReveal.targetId === myId && tempReveal.index === idx;
    const isInitialPeek = viewState.phase === "peek" && me.peekedCount < 2 && c;
    const canPeekAction = isMyTurn && viewState.turnStep === "action_peek" && c;
    const canSelectReplace = isMyTurn && (viewState.turnStep === "after_deck" || viewState.turnStep === "after_discard") && c;
    const canSwapOwn = isMyTurn && viewState.turnStep === "action_swap_own" && c;
    const shouldHint = isInitialPeek || canPeekAction || (canSwapOwn && swapOwnIndex === null);

    myArea.appendChild(
      renderCardEl(c, {
        revealValue: rev ? tempReveal.value : undefined,
        revealAction: rev ? tempReveal.action : undefined,
        clickable: isInitialPeek || canPeekAction || canSelectReplace || canSwapOwn,
        hint: shouldHint,
        selected: selectedOwnIndices.has(idx) || swapOwnIndex === idx,
        onClick: () => {
          if (isInitialPeek) return sendAction({ type: "INITIAL_PEEK", index: idx });
          if (canPeekAction) return sendAction({ type: "DO_PEEK", index: idx });
          if (canSwapOwn) {
            swapOwnIndex = idx;
            render();
            return;
          }
          if (canSelectReplace) {
            if (selectedOwnIndices.has(idx)) selectedOwnIndices.delete(idx);
            else selectedOwnIndices.add(idx);
            render();
          }
        },
      })
    );
  });

  // Aktionsleiste
  const bar = $("action-bar");
  bar.innerHTML = "";
  if (viewState.phase === "playing" && isMyTurn) {
    if (viewState.turnStep === "choose") {
      const hint = document.createElement("div");
      hint.className = "choice-hint";
      hint.innerHTML = `<strong>Entweder</strong> vom linken Stapel (<em>Nachziehen</em>) <strong>oder</strong> die offene Karte (<em>Ablage</em>) nehmen:`;
      bar.appendChild(hint);

      if (!viewState.caboCallerId) {
        const btnCabo = document.createElement("button");
        btnCabo.className = "danger";
        btnCabo.textContent = "CABO ansagen!";
        btnCabo.onclick = () => sendAction({ type: "CALL_CABO" });
        bar.appendChild(btnCabo);
      }
    }

    if (viewState.turnStep === "after_deck" || viewState.turnStep === "after_discard") {
      const btnReplace = document.createElement("button");
      btnReplace.textContent =
        selectedOwnIndices.size > 0
          ? `Ausgewählte Karte(n) ersetzen (${selectedOwnIndices.size})`
          : "Erst eigene Karte(n) anklicken";
      btnReplace.disabled = selectedOwnIndices.size === 0;
      btnReplace.onclick = () => {
        sendAction({ type: "REPLACE_CARDS", indices: [...selectedOwnIndices] });
        selectedOwnIndices.clear();
      };
      bar.appendChild(btnReplace);
    }

    if (viewState.turnStep === "after_deck") {
      if (viewState.drawnCard?.action) {
        const btnAct = document.createElement("button");
        btnAct.className = "accent";
        btnAct.textContent = `Abwerfen & ${getActionLabel(viewState.drawnCard.action)}`;
        btnAct.onclick = () => {
          selectedOwnIndices.clear();
          sendAction({ type: "START_ACTION" });
        };
        bar.appendChild(btnAct);
      } else {
        const btnDiscard = document.createElement("button");
        btnDiscard.className = "secondary";
        btnDiscard.textContent = "Abwerfen";
        btnDiscard.onclick = () => {
          selectedOwnIndices.clear();
          sendAction({ type: "DISCARD_DRAWN" });
        };
        bar.appendChild(btnDiscard);
      }
    }

    if (
      viewState.turnStep === "action_peek" ||
      viewState.turnStep === "action_spy" ||
      viewState.turnStep === "action_swap_own"
    ) {
      const btnSkip = document.createElement("button");
      btnSkip.className = "secondary";
      btnSkip.textContent = "Aktion überspringen";
      btnSkip.onclick = () => {
        swapOwnIndex = null;
        sendAction({ type: "SKIP_ACTION" });
      };
      bar.appendChild(btnSkip);
    }
  }

  // Log & Scoreboard
  $("log-box").innerHTML = viewState.log.map((l) => `<div>• ${l}</div>`).join("");
  if (viewState.roundResult) {
    $("scoreboard").innerHTML =
      "<strong>Rundenwertung:</strong><br>" +
      viewState.roundResult.sums
        .map((s) => {
          const p = viewState.players.find((pl) => pl.id === s.id);
          return `• ${s.name}: Karten-Summe <strong>${s.sum}</strong> (+${s.added} Pkt.) → Gesamt: <strong>${p ? p.score : 0} Pkt.</strong>`;
        })
        .join("<br>");
  } else {
    $("scoreboard").innerHTML =
      "<strong>Gesamtstand:</strong> " +
      viewState.players.map((p) => `${p.name}: ${p.score} Pkt.`).join(" | ");
  }
}
