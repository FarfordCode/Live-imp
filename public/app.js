const socket = io();
const $ = (id) => document.getElementById(id);
const landing = $("landing"), meeting = $("meeting");
let localStream = null;
let screenStream = null;
let currentRoom = null;
let displayName = "Участник";
let micOn = true, cameraOn = true;
const peers = new Map();
const peerNames = new Map();
const remoteElements = new Map();

const rtcConfig = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun.cloudflare.com:3478" }
  ]
};

function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove("show"), 2600);
}
function showError(message) { $("landingError").textContent = message || ""; }
function initials(name) { return (name || "?").trim().slice(0, 1).toUpperCase(); }

$("showJoinBtn").onclick = () => $("joinForm").classList.toggle("hidden");
$("createBtn").onclick = () => {
  showError("");
  displayName = $("displayName").value.trim() || "Участник";
  socket.emit("create-room", ({ roomId }) => joinRoom(roomId));
};
$("joinBtn").onclick = () => {
  showError("");
  displayName = $("displayName").value.trim() || "Участник";
  joinRoom($("roomCode").value.trim().toUpperCase());
};
$("roomCode").addEventListener("keydown", e => { if (e.key === "Enter") $("joinBtn").click(); });

async function joinRoom(roomId) {
  if (!roomId) return showError("Введите код комнаты.");
  try {
    localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: { width: { ideal: 1280 }, height: { ideal: 720 } } });
  } catch (err) {
    try { localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false }); }
    catch { return showError("Не удалось получить доступ к микрофону. Разрешите доступ в браузере и попробуйте снова."); }
    toast("Камера недоступна — вы вошли только с микрофоном.");
  }
  socket.emit("join-room", { roomId, name: displayName }, async (result) => {
    if (result?.error) {
      localStream.getTracks().forEach(t => t.stop());
      localStream = null;
      return showError(result.error);
    }
    currentRoom = result.roomId;
    landing.classList.add("hidden");
    meeting.classList.remove("hidden");
    $("meetingRoomCode").textContent = currentRoom;
    $("localName").textContent = `${displayName} (вы)`;
    $("localAvatar").textContent = initials(displayName);
    $("localVideo").srcObject = localStream;
    updateLocalVideoState();
    $("meetingStatus").textContent = "Вы в комнате. Ожидаем подключения участников…";
    result.peers.forEach(peer => {
      peerNames.set(peer.id, peer.name);
      createPeer(peer.id, true);
    });
    renderParticipants(result.peers.concat([{ id: result.selfId, name: displayName }]));
  });
}

function createPeer(peerId, initiator) {
  if (peers.has(peerId)) return peers.get(peerId);
  const pc = new RTCPeerConnection(rtcConfig);
  peers.set(peerId, pc);
  if (localStream) localStream.getTracks().forEach(track => pc.addTrack(track, localStream));
  pc.onicecandidate = event => {
    if (event.candidate) socket.emit("signal", { to: peerId, data: { candidate: event.candidate } });
  };
  pc.ontrack = event => {
    let video = remoteElements.get(peerId);
    if (!video) {
      const tile = document.createElement("div");
      tile.className = "video-tile";
      tile.id = `tile-${peerId}`;
      video = document.createElement("video");
      video.autoplay = true; video.playsInline = true;
      const placeholder = document.createElement("div");
      placeholder.className = "video-placeholder";
      const avatar = document.createElement("div");
      avatar.className = "avatar large";
      avatar.textContent = initials(peerNames.get(peerId));
      placeholder.append(avatar);
      const name = document.createElement("span");
      name.className = "tile-name";
      name.textContent = peerNames.get(peerId) || "Участник";
      tile.append(video, placeholder, name);
      $("videoGrid").append(tile);
      remoteElements.set(peerId, video);
    }
    if (event.streams[0]) video.srcObject = event.streams[0];
    const tile = $(`tile-${peerId}`);
    const placeholder = tile?.querySelector(".video-placeholder");
    if (placeholder) placeholder.style.display = "none";
    $("meetingStatus").textContent = "Связь с участниками установлена.";
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "failed") $("meetingStatus").textContent = "Не удалось установить прямое соединение. Возможно, сети нужен TURN-сервер.";
  };
  if (initiator) {
    pc.createOffer().then(offer => pc.setLocalDescription(offer))
      .then(() => socket.emit("signal", { to: peerId, data: { description: pc.localDescription } }))
      .catch(err => console.error("Offer error", err));
  }
  return pc;
}

socket.on("user-joined", ({ id, name }) => {
  peerNames.set(id, name);
  renderParticipantsFromServer();
});
socket.on("participants", list => renderParticipants(list));
socket.on("user-left", ({ id }) => {
  peers.get(id)?.close();
  peers.delete(id); peerNames.delete(id);
  remoteElements.delete(id);
  $(`tile-${id}`)?.remove();
});
socket.on("signal", async ({ from, data }) => {
  const pc = createPeer(from, false);
  try {
    if (data.description) {
      await pc.setRemoteDescription(data.description);
      if (data.description.type === "offer") {
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        socket.emit("signal", { to: from, data: { description: pc.localDescription } });
      }
    } else if (data.candidate) {
      await pc.addIceCandidate(data.candidate);
    }
  } catch (err) { console.error("Signaling error", err); }
});

function renderParticipantsFromServer() {
  // The server emits the authoritative list immediately after joins.
}
function renderParticipants(list) {
  $("participantCount").textContent = list.length;
  $("participantList").innerHTML = "";
  list.forEach(person => {
    peerNames.set(person.id, person.name);
    const row = document.createElement("div");
    row.className = "participant";
    const avatar = document.createElement("div");
    avatar.className = "mini-avatar";
    avatar.textContent = initials(person.name);
    const name = document.createElement("span");
    name.textContent = person.id === socket.id ? `${person.name} (вы)` : person.name;
    const state = document.createElement("small");
    state.textContent = person.id === socket.id ? "Вы" : "На связи";
    row.append(avatar, name, state);
    $("participantList").append(row);
  });
  document.querySelectorAll(".video-tile").forEach(tile => {
    const video = tile.querySelector("video");
    if (video && video.id !== "localVideo" && !video.srcObject) {
      const id = tile.id.replace("tile-", "");
      const label = tile.querySelector(".tile-name");
      if (label) label.textContent = peerNames.get(id) || "Участник";
    }
  });
}

$("micBtn").onclick = () => {
  if (!localStream) return;
  micOn = !micOn;
  localStream.getAudioTracks().forEach(t => t.enabled = micOn);
  $("micBtn").classList.toggle("off", !micOn);
  $("micBtn").querySelector("small").textContent = micOn ? "Микрофон" : "Микрофон выкл.";
  $("micBtn").querySelector("span").textContent = micOn ? "🎙" : "🔇";
};
$("cameraBtn").onclick = () => {
  if (!localStream) return;
  cameraOn = !cameraOn;
  localStream.getVideoTracks().forEach(t => t.enabled = cameraOn);
  updateLocalVideoState();
  $("cameraBtn").classList.toggle("off", !cameraOn);
  $("cameraBtn").querySelector("small").textContent = cameraOn ? "Камера" : "Камера выкл.";
};
function updateLocalVideoState() {
  const hasVideo = localStream?.getVideoTracks().length > 0 && cameraOn;
  $("localPlaceholder").style.display = hasVideo ? "none" : "flex";
  $("localVideo").style.display = hasVideo ? "block" : "none";
}

$("shareBtn").onclick = async () => {
  if (screenStream) return stopScreenShare();
  try {
    screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    const screenTrack = screenStream.getVideoTracks()[0];
    peers.forEach(pc => {
      const sender = pc.getSenders().find(s => s.track?.kind === "video");
      if (sender) sender.replaceTrack(screenTrack);
    });
    $("localVideo").srcObject = screenStream;
    $("localPlaceholder").style.display = "none";
    $("localVideo").style.display = "block";
    $("shareBtn").classList.add("off");
    screenTrack.onended = stopScreenShare;
    toast("Демонстрация экрана включена.");
  } catch { toast("Демонстрация экрана отменена или недоступна."); }
};
async function stopScreenShare() {
  if (!screenStream) return;
  screenStream.getTracks().forEach(t => t.stop());
  screenStream = null;
  const cameraTrack = localStream?.getVideoTracks()[0];
  peers.forEach(pc => {
    const sender = pc.getSenders().find(s => s.track?.kind === "video");
    if (sender && cameraTrack) sender.replaceTrack(cameraTrack);
  });
  $("localVideo").srcObject = localStream;
  updateLocalVideoState();
  $("shareBtn").classList.remove("off");
}

function switchTab(tab) {
  const chat = tab === "chat";
  $("peoplePanel").classList.toggle("hidden", chat);
  $("chatPanel").classList.toggle("hidden", !chat);
  document.querySelectorAll(".tab").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
}
document.querySelectorAll(".tab").forEach(b => b.onclick = () => switchTab(b.dataset.tab));
$("chatToggleBtn").onclick = () => switchTab("chat");
$("chatForm").onsubmit = e => {
  e.preventDefault();
  const input = $("chatInput");
  const text = input.value.trim();
  if (!text) return;
  socket.emit("chat-message", { text });
  input.value = "";
};
socket.on("chat-message", msg => addChatMessage(msg));
socket.on("system-message", msg => addSystemMessage(msg.text));
function addChatMessage(msg) {
  const box = $("chatMessages");
  box.querySelector(".empty-chat")?.remove();
  const item = document.createElement("div");
  item.className = "chat-message";
  const author = document.createElement("b");
  author.textContent = msg.id === socket.id ? "Вы" : msg.name;
  const body = document.createElement("div");
  body.textContent = msg.text;
  item.append(author, body);
  box.append(item); box.scrollTop = box.scrollHeight;
}
function addSystemMessage(text) {
  const box = $("chatMessages");
  box.querySelector(".empty-chat")?.remove();
  const item = document.createElement("div");
  item.className = "chat-message system";
  item.textContent = text;
  box.append(item); box.scrollTop = box.scrollHeight;
}
$("copyInviteBtn").onclick = async () => {
  const link = `${location.origin}/?room=${currentRoom}`;
  try { await navigator.clipboard.writeText(`Присоединяйся к встрече Live Imposible: ${link}\nКод комнаты: ${currentRoom}`); toast("Приглашение скопировано!"); }
  catch { toast(`Код комнаты: ${currentRoom}`); }
};
const params = new URLSearchParams(location.search);
if (params.has("room")) {
  $("roomCode").value = params.get("room").toUpperCase();
  $("joinForm").classList.remove("hidden");
  $("displayName").focus();
}

async function leaveMeeting() {
  socket.emit("leave-room");
  peers.forEach(pc => pc.close()); peers.clear();
  if (screenStream) screenStream.getTracks().forEach(t => t.stop());
  if (localStream) localStream.getTracks().forEach(t => t.stop());
  localStream = null; screenStream = null; currentRoom = null;
  remoteElements.clear(); peerNames.clear();
  $("videoGrid").querySelectorAll(".video-tile:not(#localTile)").forEach(el => el.remove());
  meeting.classList.add("hidden"); landing.classList.remove("hidden");
  switchTab("people");
}
$("leaveBtn").onclick = leaveMeeting;
window.addEventListener("beforeunload", () => {
  socket.emit("leave-room");
  peers.forEach(pc => pc.close());
  localStream?.getTracks().forEach(t => t.stop());
});
