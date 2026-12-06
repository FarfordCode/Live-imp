const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: true },
  maxHttpBufferSize: 1e6
});

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, "public");
const rooms = new Map();

// Health check for Render.
app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "Live Imposible" });
});

// Serve the actual application frontend from /public.
// IMPORTANT: do not serve the old root index.html bootstrap page.
app.use(express.static(PUBLIC_DIR));

app.get("/", (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "index.html"));
});

function makeRoomId() {
  return crypto.randomBytes(3).toString("hex").toUpperCase();
}

io.on("connection", (socket) => {
  socket.on("create-room", (callback) => {
    let roomId = makeRoomId();
    while (rooms.has(roomId)) roomId = makeRoomId();
    if (typeof callback === "function") callback({ roomId });
  });

  socket.on("join-room", ({ roomId, name }, callback) => {
    roomId = String(roomId || "").trim().toUpperCase();
    name = String(name || "Участник").trim().slice(0, 32) || "Участник";

    if (!/^[A-Z0-9]{4,12}$/.test(roomId)) {
      return callback?.({ error: "Проверьте код комнаты." });
    }

    let room = rooms.get(roomId);
    if (!room) {
      room = new Map();
      rooms.set(roomId, room);
    }

    if (room.size >= 8) {
      return callback?.({ error: "В комнате уже максимум 8 участников. Для большой встречи понадобится SFU-сервер." });
    }

    const peers = [...room.entries()].map(([id, user]) => ({
      id, name: user.name
    }));

    room.set(socket.id, { name });
    socket.join(roomId);
    socket.data.roomId = roomId;
    socket.data.name = name;

    callback?.({ roomId, selfId: socket.id, peers, maxParticipants: 8 });
    socket.to(roomId).emit("user-joined", { id: socket.id, name });
    io.to(roomId).emit("participants", [...room.entries()].map(([id, u]) => ({ id, name: u.name })));
    io.to(roomId).emit("system-message", { text: `${name} присоединился(-ась) к встрече.` });
  });

  socket.on("signal", ({ to, data }) => {
    const roomId = socket.data.roomId;
    if (!roomId || !to || !data) return;
    const room = rooms.get(roomId);
    if (!room?.has(socket.id) || !room.has(to)) return;
    io.to(to).emit("signal", { from: socket.id, data });
  });

  socket.on("chat-message", ({ text }) => {
    const roomId = socket.data.roomId;
    if (!roomId) return;
    const message = String(text || "").trim().slice(0, 1000);
    if (!message) return;
    io.to(roomId).emit("chat-message", {
      id: socket.id,
      name: socket.data.name || "Участник",
      text: message,
      time: new Date().toISOString()
    });
  });

  socket.on("leave-room", () => leaveRoom(socket));
  socket.on("disconnect", () => leaveRoom(socket));
});

function leaveRoom(socket) {
  const roomId = socket.data.roomId;
  if (!roomId) return;
  const room = rooms.get(roomId);
  if (room) {
    room.delete(socket.id);
    socket.to(roomId).emit("user-left", { id: socket.id });
    io.to(roomId).emit("participants", [...room.entries()].map(([id, u]) => ({ id, name: u.name })));
    io.to(roomId).emit("system-message", { text: `${socket.data.name || "Участник"} покинул(-а) встречу.` });
    if (room.size === 0) rooms.delete(roomId);
  }
  socket.leave(roomId);
  socket.data.roomId = null;
}

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Live Imposible is running at http://localhost:${PORT}`);
});
