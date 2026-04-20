const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const os = require('os');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

// No caching — always serve the latest files
app.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});
app.use(express.static(path.join(__dirname, 'public')));

let users  = {};   // socketId -> { name, color, ip, socketId }
let dms    = {};   // dmKey(a,b) -> [messages]
let colorIdx = 0;

const COLORS = [
  '#7c6fcd','#6b8fc9','#c47f56','#9b7bb8',
  '#d47f7f','#5f9ea0','#b8945a','#7b94c4',
  '#8fba8f','#c47f9b','#6faac4','#b89040'
];

function getLocalIPs() {
  const ifaces = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) ips.push(iface.address);
    }
  }
  return ips;
}

function getSubnet(ip) {
  const p = ip.split('.');
  return p.length === 4 ? `${p[0]}.${p[1]}.${p[2]}.0/24` : 'local';
}

function clientIP(socket) {
  const raw = socket.handshake.headers['x-forwarded-for']
    || socket.handshake.address || '';
  return raw.split(',')[0].trim().replace('::ffff:', '').replace('::1', '127.0.0.1');
}

function dmKey(a, b) { return [a, b].sort().join('||'); }

io.on('connection', (socket) => {
  const myIP = clientIP(socket);
  const localIPs = getLocalIPs();
  const subnet = localIPs.length ? getSubnet(localIPs[0]) : 'local';

  socket.emit('init', {
    users: Object.values(users),
    ips: localIPs,
    subnet,
    myIp: myIP
  });

  // ── JOIN ──
  socket.on('join', ({ name }) => {
    if (!name?.trim()) return;
    const color = COLORS[colorIdx % COLORS.length]; colorIdx++;

    users[socket.id] = {
      socketId: socket.id,
      name: name.trim(),
      color,
      ip: myIP
    };

    socket.emit('joined', users[socket.id]);
    io.emit('user-list', Object.values(users));
  });

  // ── SEND DM ──
  socket.on('send-dm', ({ to, text }) => {
    if (!text?.trim()) return;
    const fromUser = users[socket.id];
    const toUser   = users[to];
    if (!fromUser || !toUser) return;

    const msg = {
      id: `${Date.now()}-${Math.random()}`,
      type: 'dm',
      from: socket.id,
      to,
      fromName:  fromUser.name,
      fromColor: fromUser.color,
      text: text.trim(),
      timestamp: Date.now()
    };

    const key = dmKey(socket.id, to);
    if (!dms[key]) dms[key] = [];
    dms[key].push(msg);
    if (dms[key].length > 300) dms[key] = dms[key].slice(-300);

    // Deliver to sender + recipient
    socket.emit('new-dm', msg);
    const target = io.sockets.sockets.get(to);
    if (target) target.emit('new-dm', msg);
  });

  // ── FETCH DM HISTORY ──
  socket.on('get-dm-history', ({ with: withId }) => {
    const key = dmKey(socket.id, withId);
    socket.emit('dm-history', {
      with: withId,
      messages: (dms[key] || []).slice(-100)
    });
  });

  // ── DISCONNECT ──
  socket.on('disconnect', () => {
    if (users[socket.id]) {
      delete users[socket.id];
      io.emit('user-list', Object.values(users));
    }
  });
});

const PORT = process.env.PORT || 3000;

const MAX_PORT = PORT + 10; // never climb higher than 10 above the base port

function startServer(port = PORT) {
  if (port > MAX_PORT) {
    return Promise.reject(
      new Error(`Could not find a free port between ${PORT} and ${MAX_PORT}. Stop other servers first.`)
    );
  }

  return new Promise((resolve, reject) => {
    function onListening() {
      server.removeListener('error', onError);
      const p = server.address().port;
      const ips = getLocalIPs();
      console.log('\n╔══════════════════════════════════════╗');
      console.log('║           LAN Chat Server            ║');
      console.log('╚══════════════════════════════════════╝\n');
      console.log(`  Local:   http://localhost:${p}`);
      ips.forEach(ip => console.log(`  Network: http://${ip}:${p}`));
      console.log('\n  Share the Network URL with others on the same WiFi\n');
      resolve({ port: p, ips });
    }
    function onError(err) {
      server.removeListener('listening', onListening);
      if (err.code === 'EADDRINUSE') {
        console.log(`Port ${port} busy, trying ${port + 1}...`);
        startServer(port + 1).then(resolve).catch(reject);
      } else {
        reject(err);
      }
    }
    server.once('listening', onListening);
    server.once('error', onError);
    server.listen(port, '0.0.0.0');
  });
}

if (require.main === module) startServer().catch(console.error);

module.exports = { startServer, getLocalIPs, PORT };
