const ITEM_SPAWNS = [
  { id: "berries-east", name: "Wild berries", x: 8, z: -8 },
  { id: "apple-trail", name: "Trail apple", x: -9, z: -5 },
  { id: "beans-crate", name: "Camp beans", x: 14, z: 7 },
  { id: "water-flask", name: "Water flask", x: -14, z: 8 },
  { id: "energy-bar", name: "Energy bar", x: 4, z: -18 }
];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      if (request.headers.get("Upgrade") === "websocket") return new Response("WebSocket endpoint", { status: 426 });
      return Response.json({ ok: true, service: "upward", multiplayer: "durable-objects", maxPlayersPerRoom: 20 });
    }
    if (url.pathname === "/api/token" && request.method === "POST") {
      const clientId = env.DISCORD_CLIENT_ID;
      const clientSecret = env.DISCORD_CLIENT_SECRET;
      if (!clientId || !clientSecret) return Response.json({ error: "Discord OAuth is not configured. Standalone testing still works." }, { status: 501 });
      let data;
      try { data = await request.json(); } catch { return Response.json({ error: "Invalid request." }, { status: 400 }); }
      if (typeof data?.code !== "string" || data.code.length > 2048) return Response.json({ error: "Invalid authorization code." }, { status: 400 });
      try {
        const body = new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: "authorization_code", code: data.code });
        const response = await fetch("https://discord.com/api/oauth2/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
        const token = await response.json();
        if (!response.ok || !token.access_token) return Response.json({ error: "Discord authorization failed." }, { status: 401 });
        return Response.json({ access_token: token.access_token });
      } catch { return Response.json({ error: "Could not reach Discord OAuth." }, { status: 502 }); }
    }
    if (url.pathname === "/ws") {
      const roomId = (url.searchParams.get("room") || "ridge-lobby").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48) || "ridge-lobby";
      const id = env.GAME_ROOMS.idFromName(roomId);
      return env.GAME_ROOMS.get(id).fetch(request);
    }
    return env.ASSETS.fetch(request);
  }
};

function safeName(value) {
  return String(value || "Explorer").replace(/[<>\u0000-\u001f]/g, "").slice(0, 20) || "Explorer";
}
function publicPlayer(p) {
  return { id: p.id, name: p.name, x: p.x, y: p.y, z: p.z, yaw: p.yaw, inventory: p.inventory };
}

export class GameRoom {
  constructor(ctx) {
    this.ctx = ctx;
    this.taken = new Set();
    this.lastMove = new Map();
    // Durable Object instances can be evicted and recreated. Persist shared
    // pickups so a wake-up does not make already-collected items reappear.
    this.ready = ctx.blockConcurrencyWhile(async () => {
      this.taken = new Set((await ctx.storage.get("takenItems")) || []);
    });
  }

  async fetch(request) {
    await this.ready;
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426 });
    const sockets = this.ctx.getWebSockets();
    if (sockets.length >= 20) {
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      this.ctx.acceptWebSocket(server);
      server.send(JSON.stringify({ type: "full", message: "This expedition already has 20 explorers." }));
      server.close(1008, "Room full");
      return new Response(null, { status: 101, webSocket: client });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const player = { id: crypto.randomUUID(), name: "Explorer", x: 0, y: 2, z: 6, yaw: 0, inventory: ["Water flask", "Trail mix"] };
    server.serializeAttachment({ player });
    this.ctx.acceptWebSocket(server);
    const currentPlayers = this.ctx.getWebSockets().filter(ws => ws !== server).map(ws => ws.deserializeAttachment()?.player).filter(Boolean);
    server.send(JSON.stringify({
      type: "welcome", id: player.id,
      players: currentPlayers.map(publicPlayer),
      items: ITEM_SPAWNS.filter(item => !this.taken.has(item.id)).map(item => item.id)
    }));
    this.broadcast({ type: "playerJoined", player: publicPlayer(player) }, server);
    return new Response(null, { status: 101, webSocket: client });
  }

  broadcast(payload, except = null) {
    const message = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      try { ws.send(message); } catch {}
    }
  }

  async webSocketMessage(ws, message) {
    if (typeof message !== "string" || message.length > 4096) return;
    let data;
    try { data = JSON.parse(message); } catch { return; }
    const attachment = ws.deserializeAttachment();
    const player = attachment?.player;
    if (!player) return;

    if (data.type === "join" && typeof data.name === "string") {
      player.name = safeName(data.name);
      ws.serializeAttachment({ player });
      this.broadcast({ type: "playerUpdated", player: publicPlayer(player) });
    } else if (data.type === "move") {
      const now = Date.now();
      if (now - (this.lastMove.get(player.id) || 0) < 25) return;
      this.lastMove.set(player.id, now);
      const x = Number(data.x), y = Number(data.y), z = Number(data.z), yaw = Number(data.yaw);
      if (![x, y, z, yaw].every(Number.isFinite)) return;
      player.x = Math.max(-110, Math.min(110, x));
      player.y = Math.max(-20, Math.min(120, y));
      player.z = Math.max(-110, Math.min(110, z));
      player.yaw = Math.max(-Math.PI * 8, Math.min(Math.PI * 8, yaw));
      ws.serializeAttachment({ player });
      this.broadcast({ type: "move", player: { id: player.id, x: player.x, y: player.y, z: player.z, yaw: player.yaw } }, ws);
    } else if (data.type === "take" && typeof data.itemId === "string") {
      const item = ITEM_SPAWNS.find(candidate => candidate.id === data.itemId);
      if (!item || this.taken.has(item.id) || Math.hypot(player.x - item.x, player.z - item.z) > 5.5) return;
      this.taken.add(item.id);
      await this.ctx.storage.put("takenItems", [...this.taken]);
      player.inventory.push(item.name);
      ws.serializeAttachment({ player });
      ws.send(JSON.stringify({ type: "inventory", inventory: player.inventory }));
      this.broadcast({ type: "itemTaken", itemId: item.id, by: player.id });
    } else if (data.type === "inspect" && typeof data.targetId === "string") {
      const targetSocket = this.ctx.getWebSockets().find(peer => peer !== ws && peer.deserializeAttachment()?.player?.id === data.targetId);
      const target = targetSocket?.deserializeAttachment()?.player;
      if (!target || Math.hypot(player.x - target.x, player.z - target.z) > 4.5) return;
      ws.send(JSON.stringify({ type: "inspectResult", player: { id: target.id, name: target.name, inventory: target.inventory } }));
    } else if (data.type === "ping") {
      ws.send(JSON.stringify({ type: "pong", t: data.t }));
    }
  }

  async webSocketClose(ws) {
    const player = ws.deserializeAttachment()?.player;
    if (player) {
      this.lastMove.delete(player.id);
      this.broadcast({ type: "playerLeft", id: player.id });
    }
    // Match the standalone server: a completely empty room starts fresh.
    if (this.ctx.getWebSockets().length === 0) {
      this.taken.clear();
      await this.ctx.storage.delete("takenItems");
    }
  }

  async webSocketError(ws) {
    await this.webSocketClose(ws);
  }
}
