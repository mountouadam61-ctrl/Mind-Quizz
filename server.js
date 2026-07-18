// ============================================================
//  MIND QUIZZ — Serveur WebSocket Battle Royale (temps réel)
// ============================================================
// À déployer sur un hébergeur Node.js (Render, Railway, Fly.io,
// Glitch, un VPS, etc.) — un navigateur ne peut PAS héberger de
// serveur WebSocket, il faut donc un vrai backend séparé.
//
// Installation :
//   npm install
//   node server.js
//
// Variable d'environnement PORT fournie automatiquement par la
// plupart des hébergeurs (Render/Railway) ; sinon 8080 par défaut.
// ============================================================

const WebSocket = require("ws");

const PORT = process.env.PORT || 8080;
const wss = new WebSocket.Server({ port: PORT });

// Salons en mémoire : { [lobbyId]: { hostId, status, players, currentQuestionIndex, questionAnswers, sockets: Map<userId, ws> } }
const lobbies = {};
let lobbyCounter = 1;

function makeLobbyId() {
    return "lobby_" + (lobbyCounter++) + "_" + Math.random().toString(36).slice(2, 8);
}

function publicLobby(lobby) {
    // On ne renvoie jamais la Map de sockets aux clients
    const { sockets, botInterval, ...publicData } = lobby;
    return { id: lobby.id, ...publicData };
}

function broadcastLobby(lobbyId) {
    const lobby = lobbies[lobbyId];
    if (!lobby) return;
    const payload = JSON.stringify({ type: "lobby_state", lobby: publicLobby(lobby) });
    lobby.sockets.forEach((ws) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(payload);
    });
}

function findOpenLobby() {
    return Object.values(lobbies).find(
        (l) => l.status === "waiting" && Object.keys(l.players).length < 4
    );
}

function startBotSimulation(lobbyId) {
    const lobby = lobbies[lobbyId];
    if (!lobby) return;
    if (lobby.botInterval) clearInterval(lobby.botInterval);

    lobby.botInterval = setInterval(() => {
        if (!lobbies[lobbyId] || lobby.status !== "active") {
            clearInterval(lobby.botInterval);
            return;
        }
        const bots = Object.keys(lobby.players).filter((id) => lobby.players[id].isBot);
        if (bots.length === 0) return;

        const qKey = `q${lobby.currentQuestionIndex}`;
        const answered = lobby.questionAnswers[qKey];
        const availableBots = bots.filter((b) => b !== (answered && answered.lastBotTried));

        if (Math.random() < 0.5 && availableBots.length > 0) {
            const bot = availableBots[Math.floor(Math.random() * availableBots.length)];
            const isFirstCorrect = !answered;
            if (Math.random() < 0.65) {
                if (isFirstCorrect) {
                    lobby.questionAnswers[qKey] = {
                        winnerId: bot,
                        winnerName: lobby.players[bot].name,
                        winnerAvatar: lobby.players[bot].avatar
                    };
                    lobby.players[bot].score = (lobby.players[bot].score || 0) + 100;
                } else {
                    lobby.players[bot].score = (lobby.players[bot].score || 0) + 50;
                }
                broadcastLobby(lobbyId);
            }
        }
    }, 3500);
}

wss.on("connection", (ws) => {
    ws.userId = null;
    ws.lobbyId = null;

    ws.on("message", (raw) => {
        let msg;
        try {
            msg = JSON.parse(raw);
        } catch (e) {
            return;
        }

        switch (msg.type) {
            case "join_lobby": {
                const { userId, name, avatar } = msg;
                ws.userId = userId;

                let lobby = findOpenLobby();
                let isHost = false;

                if (!lobby) {
                    const id = makeLobbyId();
                    lobby = {
                        id,
                        hostId: userId,
                        status: "waiting",
                        players: {},
                        currentQuestionIndex: 0,
                        questionAnswers: {},
                        sockets: new Map()
                    };
                    lobbies[id] = lobby;
                    isHost = true;
                }

                ws.lobbyId = lobby.id;
                lobby.players[userId] = { name, avatar, score: 0, ready: true };
                lobby.sockets.set(userId, ws);

                ws.send(JSON.stringify({ type: "joined", lobbyId: lobby.id, isHost: isHost || lobby.hostId === userId }));
                broadcastLobby(lobby.id);
                break;
            }

            case "start_with_bots": {
                const lobby = lobbies[ws.lobbyId];
                if (!lobby || lobby.hostId !== ws.userId) return;

                const bots = [
                    { id: "bot_1", name: "Lord Arthur", avatar: "🛡️" },
                    { id: "bot_2", name: "Jeanne d'Arc", avatar: "🦅" },
                    { id: "bot_3", name: "Lancelot", avatar: "⚔️" }
                ];
                bots.forEach((b) => {
                    lobby.players[b.id] = { name: b.name, avatar: b.avatar, score: 0, ready: true, isBot: true };
                });

                lobby.status = "active";
                lobby.currentQuestionIndex = 0;
                lobby.questionAnswers = {};
                broadcastLobby(lobby.id);
                startBotSimulation(lobby.id);
                break;
            }

            case "submit_answer": {
                const lobby = lobbies[ws.lobbyId];
                if (!lobby || lobby.status !== "active") return;
                const { questionIndex, isCorrect } = msg;
                if (!isCorrect) return;

                const qKey = `q${questionIndex}`;
                const player = lobby.players[ws.userId];
                if (!player) return;

                if (!lobby.questionAnswers[qKey]) {
                    lobby.questionAnswers[qKey] = {
                        winnerId: ws.userId,
                        winnerName: player.name,
                        winnerAvatar: player.avatar
                    };
                    player.score = (player.score || 0) + 100;
                } else {
                    player.score = (player.score || 0) + 50;
                }
                broadcastLobby(lobby.id);
                break;
            }

            case "next_question": {
                const lobby = lobbies[ws.lobbyId];
                if (!lobby || lobby.hostId !== ws.userId) return;

                if (lobby.currentQuestionIndex >= 9) {
                    lobby.status = "finished";
                } else {
                    lobby.currentQuestionIndex++;
                }
                broadcastLobby(lobby.id);
                break;
            }

            case "leave_lobby": {
                handleLeave(ws);
                break;
            }

            default:
                break;
        }
    });

    ws.on("close", () => handleLeave(ws));
});

function handleLeave(ws) {
    const lobby = lobbies[ws.lobbyId];
    if (!lobby) return;

    lobby.sockets.delete(ws.userId);
    delete lobby.players[ws.userId];

    if (lobby.sockets.size === 0) {
        if (lobby.botInterval) clearInterval(lobby.botInterval);
        delete lobbies[ws.lobbyId];
    } else {
        if (lobby.hostId === ws.userId) {
            lobby.hostId = Array.from(lobby.sockets.keys())[0];
        }
        broadcastLobby(ws.lobbyId);
    }
}

console.log(`Serveur WebSocket MIND QUIZZ à l'écoute sur le port ${PORT}`);
