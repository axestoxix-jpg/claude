import express from "express";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ noServer: true });
const PORT = Number(process.env.PORT || 3000);
const rooms = new Map();

app.use(express.json({ limit: "32kb" }));
app.get("/health", (_req, res) => {
  let players = 0;
  for (const room of rooms.values()) players += room.players.size;
  res.json({ ok: true, service: "upward", rooms: rooms.size, players, maxPlayersPerRoom: 20 });
});
app.post("/api/token", async (req, res) => {
  const clientId = process.env.DISCORD_CLIENT_ID;
  const clientSecret = process.env.DISCORD_CLIENT_SECRET;
  if (!clientId || !clientSecret) return res.status(501).json({ error: "Discord OAuth is not configured yet. Standalone testing still works." });
  if (typeof req.body?.code !== "string" || req.body.code.length > 2048) return res.status(400).json({ error: "Invalid authorization code." });
  try {
    const body = new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: "authorization_code", code: req.body.code });
    const tokenRes = await fetch("https://discord.com/api/oauth2/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
    const tokenData = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.access_token) return res.status(401).json({ error: "Discord authorization failed." });
    res.json({ access_token: tokenData.access_token });
  } catch {
    res.status(502).json({ error: "Could not reach Discord OAuth." });
  }
});

const itemSpawns = [
  { id: "berries-east", name: "Wild berries", x: 8, z: -8 },
  { id: "apple-trail", name: "Trail apple", x: -9, z: -5 },
  { id: "beans-crate", name: "Camp beans", x: 14, z: 7 },
  { id: "water-flask", name: "Water flask", x: -14, z: 8 },
  { id: "energy-bar", name: "Energy bar", x: 4, z: -18 }
];
function getRoom(id) {
  if (!rooms.has(id)) rooms.set(id, { players: new Map(), taken: new Set() });
  return rooms.get(id);
}
function send(ws, payload) { if (ws.readyState === 1) ws.send(JSON.stringify(payload)); }
function broadcast(room, payload, except = null) {
  for (const peer of room.players.values()) if (peer.ws !== except) send(peer.ws, payload);
}
function safeName(value) { return String(value || "Explorer").replace(/[<>\\u0000-\\u001f]/g, "").slice(0, 20) || "Explorer"; }
function publicPlayer(p) { return { id: p.id, name: p.name, x: p.x, y: p.y, z: p.z, yaw: p.yaw, inventory: p.inventory }; }

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url || "/", "http://localhost");
  if (url.pathname !== "/ws") return socket.destroy();
  wss.handleUpgrade(req, socket, head, ws => wss.emit("connection", ws, req, url));
});
wss.on("connection", (ws, _req, url) => {
  const roomId = (url.searchParams.get("room") || "ridge-lobby").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48) || "ridge-lobby";
  const room = getRoom(roomId);
  if (room.players.size >= 20) {
    send(ws, { type: "full", message: "This expedition already has 20 explorers." });
    ws.close(1008, "Room full");
    return;
  }
  const player = { id: crypto.randomUUID(), name: "Explorer", x: 0, y: 2, z: 6, yaw: 0, inventory: ["Water flask", "Trail mix"], ws, lastMove: 0 };
  room.players.set(player.id, player);
  ws.user = player;
  ws.room = room;
  send(ws, {
    type: "welcome", id: player.id,
    players: [...room.players.values()].filter(p => p.id !== player.id).map(publicPlayer),
    items: itemSpawns.filter(item => !room.taken.has(item.id)).map(item => item.id)
  });
  broadcast(room, { type: "playerJoined", player: publicPlayer(player) }, ws);

  ws.on("message", raw => {
    if (!ws.user || raw.length > 4096) return;
    let data;
    try { data = JSON.parse(raw.toString()); } catch { return; }
    const current = ws.user;
    if (data.type === "join" && typeof data.name === "string") {
      current.name = safeName(data.name);
      broadcast(room, { type: "playerUpdated", player: publicPlayer(current) });
    } else if (data.type === "move") {
      const now = Date.now();
      if (now - current.lastMove < 25) return;
      current.lastMove = now;
      const x = Number(data.x), y = Number(data.y), z = Number(data.z), yaw = Number(data.yaw);
      if (![x, y, z, yaw].every(Number.isFinite)) return;
      current.x = Math.max(-110, Math.min(110, x));
      current.y = Math.max(-20, Math.min(120, y));
      current.z = Math.max(-110, Math.min(110, z));
      current.yaw = Math.max(-Math.PI * 8, Math.min(Math.PI * 8, yaw));
      broadcast(room, { type: "move", player: { id: current.id, x: current.x, y: current.y, z: current.z, yaw: current.yaw } }, ws);
    } else if (data.type === "take" && typeof data.itemId === "string") {
      const item = itemSpawns.find(candidate => candidate.id === data.itemId);
      if (!item || room.taken.has(item.id)) return;
      if (Math.hypot(current.x - item.x, current.z - item.z) > 5.5) return;
      room.taken.add(item.id);
      current.inventory.push(item.name);
      send(ws, { type: "inventory", inventory: current.inventory });
      broadcast(room, { type: "itemTaken", itemId: item.id, by: current.id });
    } else if (data.type === "inspect" && typeof data.targetId === "string") {
      const target = room.players.get(data.targetId);
      if (!target || target.id === current.id) return;
      if (Math.hypot(current.x - target.x, current.z - target.z) > 4.5) return;
      send(ws, { type: "inspectResult", player: { id: target.id, name: target.name, inventory: target.inventory } });
    } else if (data.type === "ping") send(ws, { type: "pong", t: data.t });
  });
  ws.on("close", () => {
    const current = ws.user;
    if (!current) return;
    room.players.delete(current.id);
    broadcast(room, { type: "playerLeft", id: current.id });
    if (room.players.size === 0) rooms.delete(roomId);
  });
});

if (process.env.NODE_ENV === "production") {
  app.use(express.static(path.resolve(__dirname, "../dist"), { maxAge: "1h" }));
  app.get("/{*splat}", (_req, res) => res.sendFile(path.resolve(__dirname, "../dist/index.html")));
}
server.listen(PORT, "0.0.0.0", () => console.log("UPWARD server listening on port " + PORT));
process.on("SIGTERM", () => server.close(() => process.exit(0)));