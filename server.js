const WebSocket = require('ws');
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = 3000;
const MAP_SIZE = 1000;
const PLAYER_RADIUS = 15;
const BULLET_SPEED = 8;
const BULLET_LIFE = 80;     // кадров
const PLAYER_SPEED = 3;
const FIRE_COOLDOWN = 12;   // кадров
const DAMAGE = 20;
const MAX_HP = 100;
const TICK_RATE = 30;       // обновлений в секунду

// HTTP-сервер для раздачи клиента
const server = http.createServer((req, res) => {
  if (req.url === '/' || req.url === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    fs.createReadStream(path.join(__dirname, 'public/index.html')).pipe(res);
  } else {
    res.writeHead(404); res.end();
  }
});

const wss = new WebSocket.Server({ server });

const players = new Map();   // id -> player
const bullets = new Map();   // id -> bullet
let nextId = 1;

function spawnPlayer(id, name) {
  return {
    id, name,
    x: Math.random() * (MAP_SIZE - 100) + 50,
    y: Math.random() * (MAP_SIZE - 100) + 50,
    angle: 0,
    hp: MAX_HP,
    score: 0,
    keys: {},
    cooldown: 0,
    color: `hsl(${Math.floor(Math.random()*360)}, 70%, 55%)`
  };
}

function broadcast(msg, exceptId = null) {
  const data = JSON.stringify(msg);
  for (const [id, ws] of clients) {
    if (id !== exceptId && ws.readyState === WebSocket.OPEN) ws.send(data);
  }
}

const clients = new Map();

wss.on('connection', (ws) => {
  const id = nextId++;
  clients.set(id, ws);

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === 'join') {
      const p = spawnPlayer(id, (msg.name || 'anon').slice(0, 16));
      players.set(id, p);
      ws.send({ type: 'welcome', id, mapSize: MAP_SIZE });
      broadcast({ type: 'playerJoined', player: { id: p.id, name: p.name, x: p.x, y: p.y, angle: p.angle, hp: p.hp, score: p.score, color: p.color }});
    }

    if (msg.type === 'input' && players.has(id)) {
      const p = players.get(id);
      p.keys = msg.keys || {};
      p.angle = msg.angle || 0;
    }

    if (msg.type === 'shoot' && players.has(id)) {
      const p = players.get(id);
      if (p.cooldown <= 0 && p.hp > 0) {
        const bid = nextId++;
        bullets.set(bid, {
          id: bid,
          ownerId: id,
          x: p.x + Math.cos(p.angle) * (PLAYER_RADIUS + 4),
          y: p.y + Math.sin(p.angle) * (PLAYER_RADIUS + 4),
          vx: Math.cos(p.angle) * BULLET_SPEED,
          vy: Math.sin(p.angle) * BULLET_SPEED,
          life: BULLET_LIFE
        });
        p.cooldown = FIRE_COOLDOWN;
        broadcast({ type: 'bulletSpawn', bullet: bullets.get(bid) }, id);
        ws.send(JSON.stringify({ type: 'bulletSpawn', bullet: bullets.get(bid) }));
      }
    }
  });

  ws.on('close', () => {
    clients.delete(id);
    players.delete(id);
    broadcast({ type: 'playerLeft', id });
  });
});

// Игровой цикл
setInterval(() => {
  // движение игроков
  for (const p of players.values()) {
    if (p.hp <= 0) continue;
    let dx = 0, dy = 0;
    if (p.keys['w']) dy -= 1;
    if (p.keys['s']) dy += 1;
    if (p.keys['a']) dx -= 1;
    if (p.keys['d']) dx += 1;
    const len = Math.hypot(dx, dy);
    if (len > 0) {
      p.x += (dx / len) * PLAYER_SPEED;
      p.y += (dy / len) * PLAYER_SPEED;
    }
    p.x = Math.max(PLAYER_RADIUS, Math.min(MAP_SIZE - PLAYER_RADIUS, p.x));
    p.y = Math.max(PLAYER_RADIUS, Math.min(MAP_SIZE - PLAYER_RADIUS, p.y));
    if (p.cooldown > 0) p.cooldown--;
  }

  // движение пуль + коллизии
  const deadBullets = [];
  for (const b of bullets.values()) {
    b.x += b.vx; b.y += b.vy; b.life--;
    if (b.life <= 0 || b.x < 0 || b.x > MAP_SIZE || b.y < 0 || b.y > MAP_SIZE) {
      deadBullets.push(b.id); continue;
    }
    // попадание
    for (const p of players.values()) {
      if (p.id === b.ownerId || p.hp <= 0) continue;
      const d = Math.hypot(p.x - b.x, p.y - b.y);
      if (d < PLAYER_RADIUS) {
        p.hp -= DAMAGE;
        deadBullets.push(b.id);
        if (p.hp <= 0) {
          const killer = players.get(b.ownerId);
          if (killer) killer.score++;
          broadcast({ type: 'kill', killerId: b.ownerId, victimId: p.id });
          // респавн через 2 сек
          setTimeout(() => {
            if (players.has(p.id)) {
              p.hp = MAX_HP;
              p.x = Math.random() * (MAP_SIZE - 100) + 50;
              p.y = Math.random() * (MAP_SIZE - 100) + 50;
              broadcast({ type: 'respawn', player: { id: p.id, x: p.x, y: p.y, hp: p.hp, score: p.score }});
            }
          }, 2000);
        }
        break;
      }
    }
  }
  deadBullets.forEach(id => bullets.delete(id));

  // рассылка состояния
  const state = {
    type: 'state',
    players: [...players.values()].map(p => ({
      id: p.id, name: p.name, x: p.x, y: p.y, angle: p.angle, hp: p.hp, score: p.score, color: p.color
    })),
    bullets: [...bullets.values()]
  };
  const data = JSON.stringify(state);
  for (const [, ws] of clients) {
    if (ws.readyState === WebSocket.OPEN) ws.send(data);
  }
}, 1000 / TICK_RATE);

server.listen(PORT, () => console.log(`Server on http://localhost:${PORT}`));
