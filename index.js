const express = require("express");
const path = require("path");
const app = express();
app.set("views", path.join(__dirname, "views"));
app.set("view engine", "html");
app.engine("html", require("ejs").renderFile);

const http = require("http");
const server = http.createServer(app);
const { Server } = require("socket.io");
const io = new Server(server);

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// Cache of date -> Promise<puzzle json> so we only hit NYT once per day.
const puzzles = new Map();

function getPuzzle(date) {
  if (!puzzles.has(date)) {
    const url = `https://www.nytimes.com/svc/connections/v2/${date}.json`;
    console.log(`fetching ${url}`);
    const puzzle = fetch(url).then((res) => {
      if (!res.ok) {
        throw new Error(`${url} responded with ${res.status}`);
      }
      return res.json();
    });
    // Don't cache failures, so the next request retries.
    puzzle.catch(() => puzzles.delete(date));
    puzzles.set(date, puzzle);
    if (puzzles.size > 7) {
      puzzles.delete(puzzles.keys().next().value);
    }
  }
  return puzzles.get(date);
}

app.get("/", async (req, res) => {
  const date = new Date().toLocaleDateString("sv", {
    timeZone: "Australia/Sydney",
  });
  try {
    const json = await getPuzzle(date);
    const words = json.categories.flatMap(({ cards }, i) =>
      cards.map((card) => ({ ...card, solutionNo: i + 1 })),
    );
    words.sort((a, b) => a.position - b.position);
    res.render("index", { words, categories: json.categories, date });
  } catch (err) {
    console.error(err);
    res
      .status(502)
      .send("Couldn't load today's puzzle, please try again shortly.");
  }
});

// Per-puzzle game state. The server checks every guess so scores and
// mistakes survive refreshes and players can't award themselves points.
// date -> { solved: Map<solutionNo, playerId>, players: Map<playerId, player> }
const games = new Map();
const MAX_MISTAKES = 4;
const PLAYER_ID_PATTERN = /^[\w-]{1,64}$/;
const numbersToWords = ["one", "two", "three", "four"];

function getGame(date) {
  if (!games.has(date)) {
    games.set(date, { solved: new Map(), players: new Map() });
    if (games.size > 7) {
      games.delete(games.keys().next().value);
    }
  }
  return games.get(date);
}

function cleanName(name) {
  return typeof name === "string" && name.trim()
    ? name.trim().slice(0, 20)
    : "Player";
}

function scoreOf(game, playerId) {
  let score = 0;
  for (const by of game.solved.values()) {
    if (by === playerId) score++;
  }
  return score;
}

function isOver(game) {
  const active = [...game.players.values()].filter((p) => p.connections > 0);
  return (
    game.solved.size === 4 ||
    (active.length > 0 && active.every((p) => p.mistakesRemaining === 0))
  );
}

function gameState(game) {
  return {
    solved: [...game.solved].map(([solutionNo, by]) => ({ solutionNo, by })),
    players: [...game.players].map(([id, p]) => ({
      id,
      name: p.name,
      score: scoreOf(game, id),
      mistakesRemaining: p.mistakesRemaining,
      connected: p.connections > 0,
    })),
    over: isOver(game),
  };
}

io.on("connection", (socket) => {
  const { date, playerId } = socket.handshake.query;
  if (
    typeof date !== "string" ||
    !DATE_PATTERN.test(date) ||
    typeof playerId !== "string" ||
    !PLAYER_ID_PATTERN.test(playerId)
  ) {
    socket.disconnect(true);
    return;
  }
  if (!puzzles.has(date)) {
    // Usually means the server restarted (or the puzzle rolled over) since
    // the page loaded, so get the client to load a fresh page.
    socket.emit("reload");
    socket.disconnect();
    return;
  }

  const game = getGame(date);
  if (!game.players.has(playerId)) {
    game.players.set(playerId, {
      name: "Player",
      mistakesRemaining: MAX_MISTAKES,
      guesses: new Set(),
      connections: 0,
    });
  }
  const player = game.players.get(playerId);
  player.name = cleanName(socket.handshake.query.name);
  player.connections++;
  console.log(`${player.name} connected to ${date}`);

  const broadcastState = () => io.to(date).emit("state", gameState(game));

  // Players are grouped by puzzle date so different puzzles don't interfere.
  socket.join(date);
  broadcastState();

  socket.on("guess", async (msg, ack) => {
    const reply = typeof ack === "function" ? ack : () => {};
    const words = msg?.words;
    if (
      !Array.isArray(words) ||
      words.length !== 4 ||
      !words.every((w) => typeof w === "string") ||
      new Set(words).size !== 4
    ) {
      return reply({ result: "invalid" });
    }

    let puzzle;
    try {
      puzzle = await getPuzzle(date);
    } catch {
      return reply({ result: "invalid" });
    }
    const groupOf = new Map();
    puzzle.categories.forEach(({ cards }, i) => {
      for (const card of cards) groupOf.set(card.content, i + 1);
    });
    if (!words.every((w) => groupOf.has(w))) {
      return reply({ result: "invalid" });
    }
    if (player.mistakesRemaining === 0 || isOver(game)) {
      return reply({ result: "invalid" });
    }

    const groups = words.map((w) => groupOf.get(w));
    if (groups.some((g) => game.solved.has(g))) {
      // Someone solved (part of) this guess while it was in flight.
      return reply({ result: "taken" });
    }

    const key = [...words].sort().join("|");
    if (player.guesses.has(key)) {
      return reply({ result: "repeat" });
    }
    player.guesses.add(key);

    const counts = new Map();
    for (const g of groups) counts.set(g, (counts.get(g) || 0) + 1);

    if (counts.size === 1) {
      const solutionNo = groups[0];
      game.solved.set(solutionNo, playerId);
      reply({ result: "correct", solutionNo });
      const score = scoreOf(game, playerId);
      const drubbing = score === 4 ? " And that's a drubbing!!!" : "";
      socket.to(date).emit("solution", {
        solutionNo,
        text: `${player.name}: That's ${numbersToWords[score - 1]}!${drubbing}`,
      });
    } else {
      player.mistakesRemaining--;
      reply({ result: "wrong", oneAway: [...counts.values()].includes(3) });
    }
    broadcastState();
  });

  socket.on("rename", (name) => {
    player.name = cleanName(name);
    broadcastState();
  });

  socket.on("reset", () => {
    if (!isOver(game)) return;
    game.solved.clear();
    for (const p of game.players.values()) {
      p.mistakesRemaining = MAX_MISTAKES;
      p.guesses.clear();
    }
    io.to(date).emit("reset");
  });

  socket.on("disconnect", () => {
    player.connections--;
    broadcastState();
  });
});

const port = process.env.PORT || 3000;
server.listen(port, () => {
  console.log(`listening on port ${port}`);
});
