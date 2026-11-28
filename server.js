const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static('public'));

const games = {};
const newPin = () => { let p; do p = String(Math.floor(100000 + Math.random() * 900000)); while (games[p]); return p; };
const board = g => [...g.players.values()].sort((a, b) => b.score - a.score).map(p => ({ name: p.name, score: p.score }));
const names = g => [...g.players.values()].map(p => p.name);
const str = (v, n) => String(v ?? '').trim().slice(0, n);

function cleanQuiz(raw) {
  if (!Array.isArray(raw)) return null;
  const quiz = raw.slice(0, 50).map(q => {
    const options = (Array.isArray(q.options) ? q.options : []).slice(0, 4).map(o => str(o, 80)).filter(Boolean);
    const correct = Number.isInteger(q.correct) ? q.correct : -1;
    const time = Math.min(60, Math.max(5, parseInt(q.time) || 20));
    return { text: str(q.text, 200), options, correct, time };
  });
  const ok = quiz.length && quiz.every(q => q.text && q.options.length >= 2 && q.correct >= 0 && q.correct < q.options.length);
  return ok ? quiz : null;
}

function sendQuestion(g) {
  const q = g.quiz[g.i];
  g.answers = new Map(); g.start = Date.now(); g.open = true;
  io.to(g.pin).emit('question', { i: g.i, total: g.quiz.length, text: q.text, options: q.options, time: q.time });
  clearTimeout(g.timer);
  g.timer = setTimeout(() => reveal(g), q.time * 1000 + 300);
}

function reveal(g) {
  if (!g.open) return;
  g.open = false; clearTimeout(g.timer);
  const q = g.quiz[g.i];
  const counts = q.options.map(() => 0);
  g.answers.forEach(a => counts[a.choice]++);
  g.players.forEach((p, id) => {
    const a = g.answers.get(id);
    const right = a && a.choice === q.correct;
    p.gain = right ? Math.round(1000 * (1 - (a.ms / (q.time * 1000)) / 2)) : 0;
    p.streak = right ? p.streak + 1 : 0;
    p.score += p.gain;
    io.to(id).emit('result', { correct: !!right, answered: !!a, gain: p.gain, score: p.score, streak: p.streak, answer: q.correct });
  });
  io.to(g.host).emit('reveal', { correct: q.correct, counts, board: board(g).slice(0, 5), last: g.i === g.quiz.length - 1 });
}

io.on('connection', socket => {
  let game = null;

  socket.on('host:create', (raw, cb) => {
    const quiz = cleanQuiz(raw);
    if (!quiz) return cb({ error: 'Every question needs text, 2+ options and a correct answer.' });
    const pin = newPin();
    game = games[pin] = { pin, host: socket.id, quiz, players: new Map(), i: -1, open: false, answers: new Map() };
    socket.join(pin);
    cb({ pin });
  });

  socket.on('player:join', ({ pin, name }, cb) => {
    const g = games[str(pin, 6)];
    name = str(name, 16);
    if (!g) return cb({ error: 'No game with that PIN.' });
    if (g.i >= 0) return cb({ error: 'That game has already started.' });
    if (!name) return cb({ error: 'Enter a nickname.' });
    if (names(g).some(n => n.toLowerCase() === name.toLowerCase())) return cb({ error: 'That nickname is taken.' });
    g.players.set(socket.id, { name, score: 0, streak: 0, gain: 0 });
    game = g; socket.join(g.pin);
    io.to(g.host).emit('players', names(g));
    cb({ name });
  });

  socket.on('host:start', () => {
    if (!game || game.host !== socket.id || game.i >= 0 || !game.players.size) return;
    game.i = 0; sendQuestion(game);
  });
  socket.on('host:skip', () => { if (game && game.host === socket.id) reveal(game); });
  socket.on('host:next', () => {
    if (!game || game.host !== socket.id || game.open) return;
    if (game.i + 1 >= game.quiz.length) io.to(game.pin).emit('end', { board: board(game) });
    else { game.i++; sendQuestion(game); }
  });

  socket.on('player:answer', choice => {
    const g = game;
    if (!g || !g.open || !g.players.has(socket.id) || g.answers.has(socket.id)) return;
    if (!Number.isInteger(choice) || choice < 0 || choice >= g.quiz[g.i].options.length) return;
    g.answers.set(socket.id, { choice, ms: Date.now() - g.start });
    io.to(g.host).emit('answered', { n: g.answers.size, total: g.players.size });
    if (g.answers.size === g.players.size) reveal(g);
  });

  socket.on('disconnect', () => {
    if (!game) return;
    if (game.host === socket.id) {
      clearTimeout(game.timer);
      io.to(game.pin).emit('closed');
      delete games[game.pin];
    } else if (game.players.delete(socket.id)) {
      io.to(game.host).emit('players', names(game));
      if (game.open && game.players.size && game.answers.size === game.players.size) reveal(game);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Quizme running on http://localhost:${PORT}`));
