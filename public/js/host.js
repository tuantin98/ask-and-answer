// Host client: create a room, control rounds, and watch answers arrive live.
const socket = io();

const $ = (id) => document.getElementById(id);
const createScreen = $('createScreen');
const roomScreen = $('roomScreen');
const statusEl = $('status');
const timerEl = $('timer');
const startBtn = $('startBtn');
const lockBtn = $('lockBtn');
const resetBtn = $('resetBtn');
const questionInput = $('questionInput');
const feed = $('feed');

let roomCode = sessionStorage.getItem('aa-host-room');
let answers = [];
let players = [];        // [{ name, joinedAt }] of connected players
let knownPlayers = new Set(); // names already rendered, so only newcomers animate
let roundStatus = 'idle';
let timerStart = null;   // local performance.now() matching the server's startTime
let rafId = null;
const feedRows = new Map();     // answer key -> its <li>, reused so scroll and selection survive new answers
const expandedCode = new Set(); // keys of code answers the host expanded
const MAX_QUESTION_LENGTH = 2000; // keep in sync with MAX_QUESTION_LENGTH in server.js
const COLLAPSED_LINES = 12;     // longer code starts collapsed (see .code-block.collapsed)

// ---------------------------------------------------------------- rendering

function renderStatus() {
  statusEl.className = `status ${roundStatus === 'idle' ? '' : roundStatus}`;
  statusEl.textContent = t(`host.status.${roundStatus}`);
  lockBtn.disabled = roundStatus !== 'open';
  // Reopening a locked round resumes it (answers kept); only "XÓA LƯỢT" clears them.
  startBtn.disabled = roundStatus === 'open' || isQuestionTooLong();
  // The question is fixed once players have seen it; clearing the round allows a new one.
  questionInput.readOnly = roundStatus !== 'idle';
  startBtn.textContent = t(roundStatus === 'locked' ? 'host.reopen' : 'host.start');
}

function isQuestionTooLong() {
  return roundStatus === 'idle' && questionInput.value.length > MAX_QUESTION_LENGTH;
}

// Grow the question box with its content, show its length, and block opening when it is too long.
function syncQuestionBox() {
  questionInput.style.height = 'auto';
  const extra = questionInput.offsetHeight - questionInput.clientHeight;
  if (questionInput.scrollHeight) questionInput.style.height = `${questionInput.scrollHeight + extra}px`;
  const len = questionInput.value.length;
  $('questionCount').textContent = `${len}/${MAX_QUESTION_LENGTH}`;
  $('questionCount').classList.toggle('over-limit', len > MAX_QUESTION_LENGTH);
  renderStatus();
}

// The draft (a question not opened yet) survives a page reload.
function setQuestion(text, draft) {
  questionInput.value = text;
  if (draft) sessionStorage.setItem('aa-host-question', text);
  else sessionStorage.removeItem('aa-host-question');
  syncQuestionBox();
}

function answerKey(a) {
  return `${a.name}|${a.attempt}|${a.responseTime}`;
}

// The Clipboard API needs HTTPS or localhost; fall back for plain-http Wi-Fi play.
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.cssText = 'position:fixed;opacity:0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}

function smallButton(label) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'small';
  btn.textContent = label;
  return btn;
}

// A code answer: label and copy button, the code itself, and an expand button when it is long.
function codeAnswer(a) {
  const key = answerKey(a);
  const box = document.createElement('div');
  box.className = 'answer';

  const bar = document.createElement('div');
  bar.className = 'code-bar';
  const tag = document.createElement('span');
  tag.className = 'code-tag';
  tag.textContent = 'CODE';
  const copy = smallButton(t('host.copy'));
  copy.addEventListener('click', async () => {
    copy.textContent = t((await copyText(a.text)) ? 'host.copied' : 'host.copyFailed');
    setTimeout(() => { copy.textContent = t('host.copy'); }, 1500);
  });
  bar.append(tag, copy);

  const pre = document.createElement('pre');
  pre.className = 'code-block';
  pre.tabIndex = 0; // scrollable by keyboard
  pre.textContent = a.text;
  box.append(bar, pre);

  const lines = a.text.split('\n').length;
  if (lines > COLLAPSED_LINES) {
    const more = smallButton('');
    const update = () => {
      const expanded = expandedCode.has(key);
      pre.classList.toggle('collapsed', !expanded);
      more.textContent = expanded ? t('host.showLess') : t('host.showMore', { n: lines });
      more.setAttribute('aria-expanded', expanded);
    };
    more.addEventListener('click', () => {
      if (!expandedCode.delete(key)) expandedCode.add(key);
      update();
    });
    update();
    box.appendChild(more);
  }
  return box;
}

function answerRow(a) {
  const li = document.createElement('li');
  // textContent (not innerHTML) so player input can never inject HTML.
  const cells = [
    ['rank', ''], // filled in by renderFeed
    ['name', a.name],
    ['answer', a.text],
    ['time', `${a.responseTime.toFixed(2)}s`],
  ];
  for (const [cls, text] of cells) {
    if (cls === 'answer' && a.type === 'code') {
      li.classList.add('code-row');
      li.appendChild(codeAnswer(a));
      continue;
    }
    const span = document.createElement('span');
    span.className = cls;
    span.textContent = text;
    li.appendChild(span);
  }
  if (a.attempt > 1) {
    const attempt = document.createElement('span');
    attempt.className = 'attempt';
    attempt.textContent = t('host.attempt', { n: a.attempt });
    li.querySelector('.name').appendChild(attempt);
  }
  return li;
}

// Number of answers per lowercased name in the current round.
function answerCounts() {
  const counts = new Map();
  for (const a of answers) counts.set(a.name.toLowerCase(), (counts.get(a.name.toLowerCase()) || 0) + 1);
  return counts;
}

function renderFeed() {
  answers.sort((a, b) => a.responseTime - b.responseTime); // fastest on top
  const keys = new Set(answers.map(answerKey));
  for (const [key, li] of feedRows) {
    if (keys.has(key)) continue;
    li.remove();
    feedRows.delete(key);
    expandedCode.delete(key);
  }
  answers.forEach((a, i) => {
    const key = answerKey(a);
    if (!feedRows.has(key)) feedRows.set(key, answerRow(a));
    const li = feedRows.get(key);
    li.querySelector('.rank').textContent = `#${i + 1}`;
    if (feed.children[i] !== li) feed.insertBefore(li, feed.children[i] ?? null);
  });
  const people = answerCounts().size;
  $('answerCount').textContent = t('host.answerCount', { people, total: answers.length });
  $('emptyFeed').classList.toggle('hidden', answers.length > 0);
  renderPlayers();
}

function playerChip(p, counts) {
  const li = document.createElement('li');
  const count = counts.get(p.name.toLowerCase()) || 0;
  if (!knownPlayers.has(p.name)) li.classList.add('new');
  if (count) li.classList.add('answered');

  const name = document.createElement('span');
  name.textContent = p.name;
  const since = document.createElement('span');
  since.className = 'since';
  since.textContent = new Date(p.joinedAt).toLocaleTimeString(currentLocale(), { hour: '2-digit', minute: '2-digit' });
  since.title = t('host.joinedAt');
  li.append(name, since);

  if (count) {
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = count > 1 ? `✓ ${count}` : '✓';
    badge.title = t('host.answeredTimes', { n: count });
    li.appendChild(badge);
  }
  return li;
}

function renderPlayers() {
  const counts = answerCounts();
  $('playerList').replaceChildren(...players.map((p) => playerChip(p, counts)));
  knownPlayers = new Set(players.map((p) => p.name));
  $('playerCount').textContent = t('host.playerCount', { n: players.length });
  $('emptyPlayers').classList.toggle('hidden', players.length > 0);
}

// The timer runs locally; the server's `elapsed` keeps it in sync after a reload.
function tick() {
  timerEl.textContent = `${((performance.now() - timerStart) / 1000).toFixed(2)}s`;
  rafId = requestAnimationFrame(tick);
}

function syncTimer(state) {
  cancelAnimationFrame(rafId);
  if (state.status === 'open') {
    timerStart = performance.now() - state.elapsed * 1000;
    tick();
  } else {
    timerEl.textContent = `${(state.status === 'locked' ? state.elapsed : 0).toFixed(2)}s`;
  }
}

function showRoom(code) {
  roomCode = code;
  sessionStorage.setItem('aa-host-room', code);
  $('roomCode').textContent = code;
  createScreen.classList.add('hidden');
  roomScreen.classList.remove('hidden');
  syncQuestionBox();
}

// `res` is the failed server reply whose error should be shown.
function showCreate(res) {
  roomCode = null;
  sessionStorage.removeItem('aa-host-room');
  showError($('hostError'), res);
  roomScreen.classList.add('hidden');
  createScreen.classList.remove('hidden');
}

// ------------------------------------------------------------- user actions

function createRoom() {
  // host:create — server generates a unique room code.
  socket.emit('host:create', (res) => showRoom(res.code));
}

$('createBtn').addEventListener('click', createRoom);
$('newRoomBtn').addEventListener('click', () => {
  if (confirm(t('host.confirmNewRoom'))) createRoom();
});
startBtn.addEventListener('click', () => socket.emit('host:start', { question: questionInput.value }));
lockBtn.addEventListener('click', () => socket.emit('host:lock'));
resetBtn.addEventListener('click', () => {
  setQuestion(''); // also drops a question that was never opened
  socket.emit('host:reset');
});
questionInput.addEventListener('input', () => setQuestion(questionInput.value, true));
$('multiToggle').addEventListener('change', (e) => {
  socket.emit('host:settings', { allowMultiple: e.target.checked });
});

// ------------------------------------------------------------ server events

// host:snapshot — full room state (after create, rejoin, start, lock, reset).
socket.on('host:snapshot', (snap) => {
  const wasIdle = roundStatus === 'idle';
  roundStatus = snap.status;
  if (roundStatus !== 'idle') setQuestion(snap.question);
  else if (!wasIdle) setQuestion(''); // round cleared or new room; otherwise keep the draft
  answers = snap.answers;
  players = snap.players;
  $('multiToggle').checked = snap.allowMultiple;
  renderStatus();
  renderFeed(); // also re-renders the player list
  syncTimer(snap);
});

// host:answer — a single new answer, pushed the moment a player submits.
socket.on('host:answer', (answer) => {
  answers.push(answer);
  renderFeed();
});

// host:players — someone joined or left.
socket.on('host:players', (list) => {
  players = list;
  renderPlayers();
});

// langchange — static text is already re-translated by i18n.js; redo the dynamic parts.
document.addEventListener('langchange', () => {
  renderStatus();
  feedRows.clear(); // rebuild the rows with translated labels
  feed.replaceChildren();
  renderFeed(); // also re-renders the player list
});

questionInput.value = sessionStorage.getItem('aa-host-question') || '';

// On (re)connect, reclaim our room if we already had one (survives page reloads).
socket.on('connect', () => {
  if (!roomCode) return;
  socket.emit('host:rejoin', { code: roomCode }, (res) => {
    if (res.ok) showRoom(res.code);
    else showCreate(res);
  });
});
