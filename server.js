/**
 * Real-time Q&A server: Express serves static pages, Socket.io handles game events.
 * All room data lives in memory (lost when the server restarts).
 */
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const MAX_ANSWER_LENGTH = { text: 500, code: 5000 }; // keep in sync with MAX_LENGTH in public/js/player.js
const MAX_QUESTION_LENGTH = 2000; // keep in sync with MAX_QUESTION_LENGTH in public/js/host.js
const MAX_OPTIONS = 8; // multiple-choice options; keep in sync with MAX_OPTIONS in public/js/host.js
const MAX_OPTION_LENGTH = 200;
const MAX_NAME_LENGTH = 30;
const ROOM_TTL_MS = 10 * 60 * 1000; // delete a room 10 minutes after its host disconnects
const MAX_ANSWERS_PER_ROUND = 20; // per-player cap when multiple answers are allowed
// Failed acks carry an error code ({ ok: false, error: 'nameTaken', ... }); public/js/i18n.js translates it.

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));
app.get('/host', (req, res) => res.sendFile(path.join(__dirname, 'public', 'host.html')));

/**
 * rooms[code] = {
 *   code, hostSocketId, cleanupTimer,
 *   status: 'idle' | 'open' | 'locked',
 *   startTime: number | null,            // Date.now() when the round was opened (shifted forward by paused time)
 *   pausedAt: number | null,             // Date.now() when the round was locked; null otherwise
 *   roundId: number,                     // increments on every "start" so clients can detect a new round
 *   question: string,                    // shown to players from "start" until "reset"; may be empty
 *   questionType: 'free' | 'choice',     // free: players write text or code; choice: players pick options
 *   options: [string],                   // choice only
 *   correct: [number],                   // choice only: indexes of the right options, secret until locked
 *   multiChoice: boolean,                // choice only: may players pick several options?
 *   allowMultiple: boolean,              // host setting: may a player answer more than once per round?
 *   players: Map<socketId, { name, joinedAt }>,
 *   answers: [{ name, type: 'text' | 'code' | 'choice', text, choices: [number], responseTime, attempt }],
 *   answerCounts: Map<lowercased name, number>  // answers per player this round
 * }
 */
const rooms = {};

// Room codes avoid look-alike characters (0/O, 1/I).
function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = Array.from({ length: 5 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  } while (rooms[code]);
  return code;
}

function publicState(room) {
  // `elapsed` lets clients run a local timer without relying on synced clocks.
  // A locked round stays frozen at the moment it was locked.
  const elapsed = room.startTime ? ((room.pausedAt ?? Date.now()) - room.startTime) / 1000 : 0;
  return {
    code: room.code,
    status: room.status,
    roundId: room.roundId,
    question: room.question,
    questionType: room.questionType,
    options: room.options,
    multiChoice: room.multiChoice,
    correct: room.status === 'locked' ? room.correct : [], // locking reveals the right options
    allowMultiple: room.allowMultiple,
    elapsed,
  };
}

// Connected players in join order: [{ name, joinedAt }].
function playerList(room) {
  return [...room.players.values()];
}

// A player's answers this round, oldest first: [{ type, text, choices, responseTime, attempt }].
function myAnswers(room, name) {
  return room.answers
    .filter((a) => a.name.toLowerCase() === name.toLowerCase())
    .map(({ name: _, ...answer }) => answer);
}

// Send the full room snapshot to the host (used on create/rejoin/reset).
function emitHostSnapshot(room) {
  if (!room.hostSocketId) return;
  io.to(room.hostSocketId).emit('host:snapshot', {
    ...publicState(room),
    correct: room.correct,
    players: playerList(room),
    answers: room.answers,
  });
}

function broadcastRoundState(room) {
  // Every player in the room learns whether the input should be open or locked.
  io.to(room.code).emit('round:state', publicState(room));
}

function clean(str, maxLen) {
  return String(str ?? '').trim().slice(0, maxLen);
}

// Answers may span lines. Text is trimmed and runs of blank lines are squeezed; code keeps its
// indentation and inner blank lines, losing only the blank lines around it.
function cleanAnswer(str, type) {
  const text = String(str ?? '').replace(/\r\n?/g, '\n');
  if (type === 'code') return text.replace(/^(?:[ \t]*\n)+/, '').trimEnd();
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

// Unique, sorted, in-range option indexes; null if `value` is anything else.
function cleanIndexes(value, optionCount) {
  if (!Array.isArray(value) || value.length > optionCount) return null;
  if (!value.every((i) => Number.isInteger(i) && i >= 0 && i < optionCount)) return null;
  return [...new Set(value)].sort((a, b) => a - b);
}

// Validate the question sent with host:start: { error } or the room fields to set.
function cleanQuestion(payload) {
  const question = cleanAnswer(payload?.question, 'code').slice(0, MAX_QUESTION_LENGTH); // keeps indentation
  if (payload?.type !== 'choice') return { question, questionType: 'free', options: [], correct: [], multiChoice: false };

  if (!Array.isArray(payload.options) || payload.options.length < 2 || payload.options.length > MAX_OPTIONS) {
    return { error: 'badOptions' };
  }
  const options = payload.options.map((o) => clean(o, MAX_OPTION_LENGTH));
  if (options.includes('')) return { error: 'badOptions' };
  const multiChoice = Boolean(payload.multiChoice);
  const correct = cleanIndexes(payload.correct, options.length);
  if (!correct?.length || (!multiChoice && correct.length > 1)) return { error: 'badCorrect' };
  return { question, questionType: 'choice', options, correct, multiChoice };
}

io.on('connection', (socket) => {
  // ---------------------------------------------------------------- HOST EVENTS

  // host:create — create a new room; this socket becomes its host.
  socket.on('host:create', (ack) => {
    const code = generateRoomCode();
    rooms[code] = {
      code,
      hostSocketId: socket.id,
      cleanupTimer: null,
      status: 'idle',
      startTime: null,
      pausedAt: null,
      roundId: 0,
      ...cleanQuestion(null),
      allowMultiple: false,
      players: new Map(),
      answers: [],
      answerCounts: new Map(),
    };
    socket.data.hostOf = code;
    ack?.({ ok: true, code });
    emitHostSnapshot(rooms[code]);
  });

  // host:rejoin — host page reloaded / reconnected; reclaim an existing room.
  socket.on('host:rejoin', ({ code } = {}, ack) => {
    const room = rooms[clean(code, 10).toUpperCase()];
    if (!room) return ack?.({ ok: false, error: 'roomGone' });
    clearTimeout(room.cleanupTimer);
    room.cleanupTimer = null;
    room.hostSocketId = socket.id;
    socket.data.hostOf = room.code;
    ack?.({ ok: true, code: room.code });
    emitHostSnapshot(room);
  });

  // Resolve the room this socket hosts (ignores requests from non-hosts).
  const hostedRoom = () => {
    const room = rooms[socket.data.hostOf];
    return room && room.hostSocketId === socket.id ? room : null;
  };

  // host:start — open a new round, or resume a locked one keeping its answers.
  // Answers and the question are only ever cleared by host:reset.
  socket.on('host:start', (payload, ack) => {
    const room = hostedRoom();
    if (!room || room.status === 'open') return;
    if (room.status === 'locked') {
      // Locking a choice question revealed the answer, so nobody may answer it any more.
      if (room.questionType === 'choice') return ack?.({ ok: false, error: 'alreadyRevealed' });
      // Skip the paused time so the timer and response times continue where they stopped.
      room.startTime += Date.now() - room.pausedAt;
    } else {
      const question = cleanQuestion(payload);
      if (question.error) return ack?.({ ok: false, error: question.error });
      Object.assign(room, question);
      room.startTime = Date.now();
      room.roundId += 1;
    }
    room.status = 'open';
    room.pausedAt = null;
    ack?.({ ok: true });
    broadcastRoundState(room);
    emitHostSnapshot(room);
  });

  // host:lock — stop accepting answers for the current round.
  socket.on('host:lock', () => {
    const room = hostedRoom();
    if (!room || room.status !== 'open') return;
    room.status = 'locked';
    room.pausedAt = Date.now();
    broadcastRoundState(room);
    emitHostSnapshot(room);
  });

  // host:settings — change room options (currently only "allow multiple answers").
  socket.on('host:settings', ({ allowMultiple } = {}) => {
    const room = hostedRoom();
    if (!room) return;
    room.allowMultiple = Boolean(allowMultiple);
    broadcastRoundState(room);
    emitHostSnapshot(room);
  });

  // host:reset — clear the question and answers, and go back to "waiting" for the next question.
  socket.on('host:reset', () => {
    const room = hostedRoom();
    if (!room) return;
    room.status = 'idle';
    room.startTime = null;
    room.pausedAt = null;
    Object.assign(room, cleanQuestion(null));
    room.answers = [];
    room.answerCounts.clear();
    broadcastRoundState(room);
    emitHostSnapshot(room);
  });

  // -------------------------------------------------------------- PLAYER EVENTS

  // player:join — enter a room with a nickname.
  socket.on('player:join', ({ code, name } = {}, ack) => {
    const room = rooms[clean(code, 10).toUpperCase()];
    name = clean(name, MAX_NAME_LENGTH);
    if (!room) return ack?.({ ok: false, error: 'roomNotFound' });
    if (!name) return ack?.({ ok: false, error: 'nameRequired' });

    const taken = [...room.players.entries()].some(
      ([id, p]) => id !== socket.id && p.name.toLowerCase() === name.toLowerCase()
    );
    if (taken) return ack?.({ ok: false, error: 'nameTaken' });

    socket.join(room.code);
    socket.data.playerOf = room.code;
    socket.data.name = name;
    room.players.set(socket.id, { name, joinedAt: room.players.get(socket.id)?.joinedAt ?? Date.now() });

    ack?.({
      ok: true,
      name,
      state: publicState(room),
      // Lets a reconnecting player keep their "already answered" status and see what they sent.
      myAnswers: myAnswers(room, name),
    });
    if (room.hostSocketId) io.to(room.hostSocketId).emit('host:players', playerList(room));
  });

  // player:answer — submit text, code or the chosen options; the server computes the response time.
  socket.on('player:answer', ({ text, type, choices } = {}, ack) => {
    const receivedAt = Date.now(); // capture first, before any other work
    const room = rooms[socket.data.playerOf];
    const name = socket.data.name;
    if (!room || !name) return ack?.({ ok: false, error: 'notJoined' });
    if (room.status !== 'open') return ack?.({ ok: false, error: 'notOpen' });

    if (room.questionType === 'choice') {
      type = 'choice';
      choices = cleanIndexes(choices, room.options.length);
      if (!choices?.length || (!room.multiChoice && choices.length > 1)) {
        return ack?.({ ok: false, error: 'badChoice' });
      }
      text = choices.map((i) => room.options[i]).join('\n');
    } else {
      type = type === 'code' ? 'code' : 'text';
      choices = [];
      text = cleanAnswer(text, type);
      if (!text) return ack?.({ ok: false, error: 'emptyAnswer' });
      if (text.length > MAX_ANSWER_LENGTH[type]) {
        return ack?.({ ok: false, error: 'answerTooLong', max: MAX_ANSWER_LENGTH[type] });
      }
    }

    const key = name.toLowerCase();
    const count = room.answerCounts.get(key) || 0;
    if (count && !room.allowMultiple) return ack?.({ ok: false, error: 'alreadyAnswered' });
    if (count >= MAX_ANSWERS_PER_ROUND) {
      return ack?.({ ok: false, error: 'tooManyAnswers', max: MAX_ANSWERS_PER_ROUND });
    }

    const responseTime = (receivedAt - room.startTime) / 1000;
    const answer = { name, type, text, choices, responseTime, attempt: count + 1 };
    room.answerCounts.set(key, answer.attempt);
    room.answers.push(answer); // arrival order == time order, so the list stays sorted

    ack?.({ ok: true, answer: { type, text, choices, responseTime, attempt: answer.attempt } });
    // Push the new answer to the host immediately.
    if (room.hostSocketId) io.to(room.hostSocketId).emit('host:answer', answer);
  });

  // ----------------------------------------------------------------- DISCONNECT

  socket.on('disconnect', () => {
    const playerRoom = rooms[socket.data.playerOf];
    if (playerRoom && playerRoom.players.delete(socket.id) && playerRoom.hostSocketId) {
      io.to(playerRoom.hostSocketId).emit('host:players', playerList(playerRoom));
    }

    const hostRoom = rooms[socket.data.hostOf];
    if (hostRoom && hostRoom.hostSocketId === socket.id) {
      // Keep the room for a while so the host can reload the page and rejoin.
      hostRoom.hostSocketId = null;
      hostRoom.cleanupTimer = setTimeout(() => {
        io.to(hostRoom.code).emit('room:closed');
        delete rooms[hostRoom.code];
      }, ROOM_TTL_MS);
    }
  });
});

server.listen(PORT, () => {
  console.log(`Player: http://localhost:${PORT}/`);
  console.log(`Host:   http://localhost:${PORT}/host`);
});
