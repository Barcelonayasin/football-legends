const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });
app.use(express.static("public"));
app.get("/health", (_, res) => res.json({ ok: true, game: "Football Legends Online" }));

const rooms = new Map();
const waiting = [];
const W = 900, H = 520;

function code() {
  return Math.random().toString(36).slice(2, 6).toUpperCase();
}
function freshRoom(id) {
  return {
    id, players: [], started: false, score: [0, 0],
    ball: { x: W/2, y: H/2, vx: 0, vy: 0 },
    inputs: {}, lastTouch: null
  };
}
function publicState(r) {
  return {
    room: r.id, started: r.started, score: r.score,
    ball: r.ball,
    players: r.players.map((p, i) => ({
      id: p.id, name: p.name, team: p.team, x: p.x, y: p.y,
      number: i + 1
    }))
  };
}
function sendState(r) {
  io.to(r.id).emit("game:state", publicState(r));
}
function attachPlayer(socket, r, name, team) {
  const p = {
    id: socket.id, name: (name || "بازیکن").slice(0, 16),
    team, x: team === 0 ? 190 : 710, y: H/2,
    vx: 0, vy: 0
  };
  r.players.push(p);
  socket.join(r.id);
  socket.data.room = r.id;
  socket.emit("room:joined", { code: r.id, team, waiting: r.players.length < 2 });
  if (r.players.length === 2) {
    r.started = true;
    r.players[0].x = 220; r.players[0].y = H/2;
    r.players[1].x = 680; r.players[1].y = H/2;
    io.to(r.id).emit("game:start", { code: r.id });
  }
  sendState(r);
}
function removeFromWaiting(id) {
  const i = waiting.indexOf(id);
  if (i !== -1) waiting.splice(i, 1);
}
io.on("connection", socket => {
  socket.on("room:create", ({ name } = {}) => {
    const id = code();
    const r = freshRoom(id);
    rooms.set(id, r);
    attachPlayer(socket, r, name, 0);
  });

  socket.on("room:join", ({ code: raw, name } = {}) => {
    const id = String(raw || "").trim().toUpperCase();
    const r = rooms.get(id);
    if (!r || r.players.length >= 2) {
      socket.emit("room:error", "اتاق پیدا نشد یا ظرفیت آن تکمیل است.");
      return;
    }
    attachPlayer(socket, r, name, 1);
  });

  socket.on("match:random", ({ name } = {}) => {
    let opponentId = null;
    while (waiting.length && !opponentId) {
      const candidate = waiting.shift();
      const candidateSocket = io.sockets.sockets.get(candidate);
      if (candidateSocket && !candidateSocket.data.room) opponentId = candidate;
    }
    if (!opponentId) {
      waiting.push(socket.id);
      socket.data.searching = true;
      socket.data.searchName = name || "بازیکن";
      socket.emit("match:searching");
      return;
    }
    const opponent = io.sockets.sockets.get(opponentId);
    if (!opponent) return;
    const id = code();
    const r = freshRoom(id);
    rooms.set(id, r);
    attachPlayer(opponent, r, opponent.data.searchName || "بازیکن", 0);
    attachPlayer(socket, r, name, 1);
  });

  socket.on("player:input", input => {
    const r = rooms.get(socket.data.room);
    if (!r || !r.started) return;
    const p = r.players.find(x => x.id === socket.id);
    if (!p) return;
    r.inputs[socket.id] = {
      dx: Math.max(-1, Math.min(1, Number(input?.dx) || 0)),
      dy: Math.max(-1, Math.min(1, Number(input?.dy) || 0)),
      kick: !!input?.kick
    };
  });

  socket.on("disconnect", () => {
    removeFromWaiting(socket.id);
    const id = socket.data.room;
    const r = rooms.get(id);
    if (!r) return;
    r.players = r.players.filter(p => p.id !== socket.id);
    io.to(id).emit("game:opponentLeft");
    if (!r.players.length) rooms.delete(id);
    else {
      r.started = false;
      sendState(r);
    }
  });
});

// Lightweight authoritative simulation.
setInterval(() => {
  for (const r of rooms.values()) {
    if (!r.started || r.players.length !== 2) continue;
    for (const p of r.players) {
      const input = r.inputs[p.id] || {};
      p.x = Math.max(35, Math.min(W - 35, p.x + (input.dx || 0) * 4.2));
      p.y = Math.max(35, Math.min(H - 35, p.y + (input.dy || 0) * 4.2));
      const d = Math.hypot(p.x - r.ball.x, p.y - r.ball.y);
      if (input.kick && d < 58) {
        const angle = Math.atan2(r.ball.y - p.y, r.ball.x - p.x);
        r.ball.vx = Math.cos(angle) * 10;
        r.ball.vy = Math.sin(angle) * 10;
        r.lastTouch = p.team;
      }
    }
    r.ball.x += r.ball.vx; r.ball.y += r.ball.vy;
    r.ball.vx *= 0.985; r.ball.vy *= 0.985;
    if (r.ball.y < 18 || r.ball.y > H - 18) r.ball.vy *= -1;
    r.ball.y = Math.max(18, Math.min(H - 18, r.ball.y));
    // Goals at the left and right ends.
    if (r.ball.x < 18 || r.ball.x > W - 18) {
      const scoringTeam = r.ball.x < 18 ? 1 : 0;
      r.score[scoringTeam]++;
      io.to(r.id).emit("game:goal", { score: r.score });
      r.ball = { x: W/2, y: H/2, vx: 0, vy: 0 };
      r.players[0].x = 220; r.players[0].y = H/2;
      r.players[1].x = 680; r.players[1].y = H/2;
    }
    sendState(r);
  }
}, 50);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Football Legends listening on ${PORT}`));
