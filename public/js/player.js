// Player client: join a room, wait for the host to open a round, submit an answer
// (or several, if the host allows multiple answers): plain text, code, or the options of a choice question.
const socket = io();

const $ = (id) => document.getElementById(id);
const joinScreen = $('joinScreen');
const gameScreen = $('gameScreen');
const joinForm = $('joinForm');
const roomCodeInput = $('roomCodeInput');
const nameInput = $('nameInput');
const joinError = $('joinError');
const statusEl = $('status');
const answerForm = $('answerForm');
const answerInput = $('answerInput');
const submitBtn = $('submitBtn');
const answerError = $('answerError');
const charCount = $('charCount');
const modeButtons = document.querySelectorAll('.mode-switch button');
const choiceAnswer = $('choiceAnswer');
const choiceList = $('choiceList');
const myAnswersEl = $('myAnswers');
const myAnswersList = $('myAnswersList');

let session = null;        // { code, name } once joined
let roundStatus = 'idle';  // mirrors the server: idle | open | locked
let roundId = 0;           // changes whenever the host opens a new question
let question = '';         // set by the host when opening the round; may be empty
let quiz = { questionType: 'free', options: [], multiChoice: false, correct: [] }; // correct stays empty until locked
let shownOptions = '';     // identifies the options on screen, so a re-render keeps the selection
let allowMultiple = false; // host setting: can we keep answering after the first submit?
let mine = [];             // our answers this round, oldest first: [{ type, text, choices, responseTime, attempt }]
let renderedMine = 0;      // how many of them are already on screen

const MAX_LENGTH = { text: 500, code: 5000 }; // keep in sync with MAX_ANSWER_LENGTH in server.js
const LETTERS = 'ABCDEFGH';
const INDENT = '  ';
let mode = 'text';         // how the next answer is sent: text | code
let tabLeaves = false;     // after Esc, Tab moves focus out of the code box instead of indenting

// Prefill the room code from ?room=XXXXX (handy for sharing a link).
const urlRoom = new URLSearchParams(location.search).get('room');
if (urlRoom) roomCodeInput.value = urlRoom.toUpperCase();

function setRound(state) {
  roundStatus = state.status;
  roundId = state.roundId;
  question = state.question;
  allowMultiple = state.allowMultiple;
  const { questionType, options, multiChoice, correct } = state;
  quiz = { questionType, options, multiChoice, correct };
}

function isChoice() {
  return quiz.questionType === 'choice';
}

function isRevealed() {
  return isChoice() && quiz.correct.length > 0;
}

function isRight(a) {
  return a.choices.length === quiz.correct.length && a.choices.every((i) => quiz.correct.includes(i));
}

function selectedChoices() {
  return [...choiceList.querySelectorAll('input:checked')].map((input) => Number(input.value));
}

// The options of a choice question; once locked, the right ones and our wrong picks are marked.
function renderChoices(canAnswer, latest) {
  $('freeAnswer').classList.toggle('hidden', isChoice());
  choiceAnswer.classList.toggle('hidden', !isChoice());
  choiceAnswer.disabled = !canAnswer;
  $('choiceHint').textContent = t(quiz.multiChoice ? 'player.pickMany' : 'player.pickOne');

  const key = JSON.stringify([roundId, quiz.options, quiz.multiChoice]);
  if (key !== shownOptions) {
    shownOptions = key;
    choiceList.replaceChildren(
      ...quiz.options.map((option, i) => {
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = quiz.multiChoice ? 'checkbox' : 'radio';
        input.name = 'choice';
        input.value = i;
        const letter = document.createElement('strong');
        letter.textContent = LETTERS[i];
        const text = document.createElement('span');
        text.textContent = option; // textContent (not innerHTML): host input
        const mark = document.createElement('span');
        mark.className = 'mark';
        label.append(input, letter, text, mark);
        return label;
      })
    );
  }

  [...choiceList.children].forEach((label, i) => {
    const input = label.querySelector('input');
    const picked = Boolean(latest?.choices.includes(i));
    if (!canAnswer && (latest || isRevealed())) input.checked = picked; // show what was sent
    const right = isRevealed() && quiz.correct.includes(i);
    const wrong = isRevealed() && picked && !right;
    label.classList.toggle('right', right);
    label.classList.toggle('wrong', wrong);
    label.querySelector('.mark').textContent = right ? `✓ ${t('player.rightOption')}` : wrong ? '✗' : '';
  });
}

choiceList.addEventListener('change', () => syncSubmit());

// The answers we sent this round, so players can review them after submitting.
function renderMine() {
  myAnswersEl.classList.toggle('hidden', mine.length === 0);
  $('myAnswersTitle').textContent = t('player.yourAnswers', { n: mine.length });
  myAnswersList.replaceChildren(
    ...mine.map((a, i) => {
      const li = document.createElement('li');
      if (i >= renderedMine) li.classList.add('new'); // only animate answers not shown before
      // textContent (not innerHTML): the answer is user input.
      const meta = document.createElement('div');
      meta.className = 'meta';
      meta.textContent = mine.length > 1 ? `${t('player.attempt', { n: a.attempt })} · ` : '';
      const time = document.createElement('strong');
      time.textContent = `${a.responseTime.toFixed(2)}s`;
      meta.appendChild(time);
      const text = document.createElement(a.type === 'code' ? 'pre' : 'div');
      text.className = a.type === 'code' ? 'code-block' : 'text';
      if (a.type === 'code') text.tabIndex = 0; // scrollable by keyboard
      text.textContent = a.text;
      if (a.type === 'choice') {
        text.textContent = a.choices.map((n) => `${LETTERS[n]}. ${quiz.options[n]}`).join('\n');
        if (isRevealed()) text.classList.add(isRight(a) ? 'right' : 'wrong');
      }
      li.append(text, meta);
      return li;
    })
  );
  renderedMine = mine.length;
}

function render(focus = true) {
  const latest = mine[mine.length - 1];
  const canAnswer = roundStatus === 'open' && (!latest || allowMultiple);
  answerInput.disabled = !canAnswer;
  renderChoices(canAnswer, latest);
  syncSubmit();
  renderMine();
  $('question').classList.toggle('hidden', !question);
  $('questionText').textContent = question; // textContent (not innerHTML): host input

  statusEl.className = 'status';
  if (latest && isRevealed()) {
    const right = isRight(latest);
    statusEl.classList.add(right ? 'open' : 'locked'); // green / red
    statusEl.textContent = t(right ? 'player.status.right' : 'player.status.wrong', { time: latest.responseTime.toFixed(2) });
  } else if (latest) {
    statusEl.classList.add('sent');
    const params = { count: mine.length, time: latest.responseTime.toFixed(2) };
    statusEl.textContent = t(canAnswer ? 'player.status.sentMore' : 'player.status.sent', params);
  } else if (roundStatus === 'open') {
    statusEl.classList.add('open');
    statusEl.textContent = t('player.status.open');
  } else if (roundStatus === 'locked') {
    statusEl.classList.add('locked');
    statusEl.textContent = t('player.status.locked');
  } else {
    statusEl.textContent = t('player.status.waiting');
  }
  if (canAnswer && focus && !isChoice()) answerInput.focus();
}

function join(code, name) {
  // player:join — ask the server to add us to the room.
  socket.emit('player:join', { code, name }, (res) => {
    if (!res.ok) {
      showError(joinError, res);
      session = null;
      sessionStorage.removeItem('aa-player');
      joinScreen.classList.remove('hidden');
      gameScreen.classList.add('hidden');
      return;
    }
    session = { code: res.state.code, name: res.name };
    sessionStorage.setItem('aa-player', JSON.stringify(session));
    setRound(res.state);
    mine = res.myAnswers || [];

    $('roomLabel').textContent = session.code;
    $('nameLabel').textContent = session.name;
    setI18nText(joinError, null);
    joinScreen.classList.add('hidden');
    gameScreen.classList.remove('hidden');
    syncAnswerBox();
    render();
  });
}

joinForm.addEventListener('submit', (e) => {
  e.preventDefault();
  join(roomCodeInput.value.trim().toUpperCase(), nameInput.value.trim());
});

function isTooLong() {
  return answerInput.value.length > MAX_LENGTH[mode];
}

function syncSubmit() {
  // answerInput is disabled whenever we cannot answer, whatever the question type.
  submitBtn.disabled = answerInput.disabled || (isChoice() ? !selectedChoices().length : isTooLong());
}

// Grow the textarea with its content and show how many characters are used.
function syncAnswerBox() {
  answerInput.style.height = 'auto';
  // Borders plus the horizontal scrollbar, which scrollHeight leaves out.
  const extra = answerInput.offsetHeight - answerInput.clientHeight;
  if (answerInput.scrollHeight) answerInput.style.height = `${answerInput.scrollHeight + extra}px`;

  const len = answerInput.value.length;
  const max = MAX_LENGTH[mode];
  charCount.textContent = `${len}/${max}`;
  charCount.classList.toggle('near-limit', len >= max * 0.9);
  charCount.classList.toggle('over-limit', len > max);
  if (len > max) setI18nText(answerError, 'err.answerTooLong', { max });
  else if (answerError.dataset.i18n === 'err.answerTooLong') setI18nText(answerError, null);
  syncSubmit();
}

// Switch between text and code; whatever is already typed stays.
function setMode(next) {
  mode = next === 'code' ? 'code' : 'text';
  const isCode = mode === 'code';
  tabLeaves = false;
  for (const btn of modeButtons) btn.setAttribute('aria-pressed', btn.dataset.mode === mode);
  answerInput.classList.toggle('code', isCode);
  answerInput.wrap = isCode ? 'off' : 'soft';
  answerInput.rows = isCode ? 12 : 5;
  answerInput.spellcheck = !isCode;
  answerInput.setAttribute('autocapitalize', isCode ? 'off' : 'sentences');
  answerInput.setAttribute('autocorrect', isCode ? 'off' : 'on');
  answerInput.dataset.i18nPlaceholder = isCode ? 'player.codePh' : 'player.answerPh';
  answerInput.placeholder = t(answerInput.dataset.i18nPlaceholder);
  syncAnswerBox();
}

for (const btn of modeButtons) {
  btn.addEventListener('click', () => {
    setMode(btn.dataset.mode);
    try { localStorage.setItem('aa-answer-mode', mode); } catch {}
    if (!answerInput.disabled) answerInput.focus();
  });
}

// Replace the selection as if typed, so undo keeps working (execCommand is the only API for that).
function insertText(text) {
  if (!document.execCommand('insertText', false, text)) {
    answerInput.setRangeText(text, answerInput.selectionStart, answerInput.selectionEnd, 'end');
    syncAnswerBox();
  }
}

// New line with the same indentation as the current one.
function insertCodeNewline() {
  const before = answerInput.value.slice(0, answerInput.selectionStart);
  const line = before.slice(before.lastIndexOf('\n') + 1);
  insertText('\n' + line.match(/^[ \t]*/)[0]);
}

// Indent at the caret, or every selected line when the selection spans several.
function indentCode() {
  const { value, selectionStart, selectionEnd } = answerInput;
  if (!value.slice(selectionStart, selectionEnd).includes('\n')) return insertText(INDENT);
  const start = value.slice(0, selectionStart).lastIndexOf('\n') + 1;
  const indented = value.slice(start, selectionEnd).replace(/^(?=.)/gm, INDENT);
  answerInput.setSelectionRange(start, selectionEnd);
  insertText(indented);
  answerInput.setSelectionRange(start, start + indented.length);
}

function clearAnswerBox() {
  answerInput.value = '';
  syncAnswerBox();
}

answerInput.addEventListener('input', syncAnswerBox);

// Text: Enter sends, Shift+Enter adds a new line. Code: Enter adds an indented line, Ctrl/Cmd+Enter
// sends, Tab indents. All ignored while an IME is composing (e.g. Vietnamese Telex).
answerInput.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  const leaving = tabLeaves && e.key === 'Tab';
  tabLeaves = mode === 'code' && e.key === 'Escape';

  if (e.key === 'Enter' && (mode === 'code' ? e.ctrlKey || e.metaKey : !e.shiftKey)) {
    e.preventDefault();
    answerForm.requestSubmit();
  } else if (mode === 'code' && e.key === 'Enter') {
    e.preventDefault();
    insertCodeNewline();
  } else if (mode === 'code' && e.key === 'Tab' && !e.shiftKey && !leaving) {
    e.preventDefault();
    indentCode();
  }
});

answerForm.addEventListener('submit', (e) => {
  e.preventDefault();
  // The server trims text (code keeps its indentation).
  const payload = isChoice() ? { choices: selectedChoices() } : { text: answerInput.value, type: mode };
  if (submitBtn.disabled || (!isChoice() && !payload.text.trim())) return;

  answerInput.disabled = true; // lock immediately to prevent double-submits
  choiceAnswer.disabled = true;
  submitBtn.disabled = true;
  setI18nText(answerError, null);

  // player:answer — send the answer; the server replies with our response time.
  socket.emit('player:answer', payload, (res) => {
    if (res.ok) {
      mine.push(res.answer);
      clearAnswerBox();
      for (const input of choiceList.querySelectorAll('input')) input.checked = false;
    } else {
      showError(answerError, res);
    }
    render();
  });
});

// round:state — host opened, locked or reset the round.
socket.on('round:state', (state) => {
  if (state.roundId !== roundId) {
    // A new round started: forget the previous answer.
    mine = [];
    clearAnswerBox();
    setI18nText(answerError, null);
  }
  if (state.status === 'idle') mine = []; // host cleared the round
  setRound(state);
  render();
});

// room:closed — the host left and the room expired.
socket.on('room:closed', () => {
  sessionStorage.removeItem('aa-player');
  session = null;
  setI18nText(joinError, 'player.roomClosed');
  joinScreen.classList.remove('hidden');
  gameScreen.classList.add('hidden');
});

// langchange — static text is already re-translated by i18n.js; redo the status line
// without pulling focus away from the language picker.
document.addEventListener('langchange', () => {
  if (session) render(false);
});

// Restore the last answer type used on this device.
let savedMode = null;
try { savedMode = localStorage.getItem('aa-answer-mode'); } catch {}
setMode(savedMode);

// On (re)connect, automatically rejoin the last room (survives reloads and network blips).
socket.on('connect', () => {
  const saved = session || JSON.parse(sessionStorage.getItem('aa-player') || 'null');
  if (saved) join(saved.code, saved.name);
});
