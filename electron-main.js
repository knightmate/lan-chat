const { app, Tray, Menu, BrowserWindow, shell, clipboard, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const { execSync } = require('child_process');
const { startServer, PORT } = require('./server');

// ── Kill any stray LAN Chat servers from previous runs ──
function killOldServers() {
  try {
    // Build port list: PORT to PORT+10
    const ports = Array.from({ length: 11 }, (_, i) => PORT + i).join(',');
    if (process.platform === 'darwin' || process.platform === 'linux') {
      execSync(
        `lsof -ti tcp:${ports} 2>/dev/null | xargs kill -9 2>/dev/null || true`,
        { shell: '/bin/sh', timeout: 3000 }
      );
    }
    // Small wait so OS releases the port
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
  } catch (_) {
    // Non-fatal — if it fails we'll just retry ports normally
  }
}

// ── Hide from Dock immediately ──
app.dock && app.dock.hide();

let tray = null;
let win = null;
let serverPort = null;
let serverIPs = [];

// ── Load tray icon (iconTemplate = macOS auto dark/light) ──
function getTrayIcon() {
  // macOS: name ending in "Template" auto-adapts to dark/light menu bar
  const templatePath = path.join(__dirname, 'public', 'iconTemplate.png');
  if (fs.existsSync(templatePath)) {
    return nativeImage.createFromPath(templatePath);
  }
  const pngPath = path.join(__dirname, 'public', 'icon.png');
  if (fs.existsSync(pngPath)) {
    return nativeImage.createFromPath(pngPath).resize({ width: 22, height: 22 });
  }
  return nativeImage.createEmpty();
}

app.whenReady().then(async () => {
  try {
    // Kill any leftover servers from previous runs so we always get a clean port
    killOldServers();

    const result = await startServer(PORT);
    serverPort = result.port;
    serverIPs  = result.ips;

    const shareUrl = serverIPs.length > 0
      ? `http://${serverIPs[0]}:${serverPort}`
      : `http://localhost:${serverPort}`;

    // ── Clear Electron cache so latest UI always loads ──
    const { session } = require('electron');
    await session.defaultSession.clearCache();
    await session.defaultSession.clearStorageData({
      storages: ['serviceworkers', 'cachestorage']
    });

    // ── Create BrowserWindow (hidden, panel style) ──
    win = new BrowserWindow({
      width: 380,
      height: 580,
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      type: 'panel',
      backgroundColor: '#f5f4f0',
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        // Disable disk cache so HTML/CSS/JS always fetched fresh from local server
        partition: 'nopersist',
      },
    });

    // Force no-cache on every request
    win.webContents.session.webRequest.onBeforeSendHeaders((details, callback) => {
      details.requestHeaders['Cache-Control'] = 'no-cache, no-store, must-revalidate';
      details.requestHeaders['Pragma'] = 'no-cache';
      callback({ requestHeaders: details.requestHeaders });
    });

    win.loadURL(`http://localhost:${serverPort}`);

    // Hide when loses focus
    win.on('blur', () => win.hide());

    // Open external links in browser
    win.webContents.setWindowOpenHandler(({ url }) => {
      shell.openExternal(url);
      return { action: 'deny' };
    });

    // ── Create Tray ──
    const icon = getTrayIcon();
    tray = new Tray(icon);
    tray.setToolTip(`LAN Chat — ${shareUrl}`);

    // Left click: toggle window
    tray.on('click', () => toggleWindow());

    // Right click: context menu
    tray.on('right-click', () => {
      const menu = Menu.buildFromTemplate([
        {
          label: 'LAN Chat',
          enabled: false,
        },
        { type: 'separator' },
        {
          label: `📋  Copy invite link`,
          click: () => {
            clipboard.writeText(shareUrl);
          },
        },
        {
          label: `🌐  Open in Browser`,
          click: () => shell.openExternal(shareUrl),
        },
        { type: 'separator' },
        {
          label: 'Quit LAN Chat',
          click: () => app.quit(),
        },
      ]);
      tray.popUpContextMenu(menu);
    });

  } catch (err) {
    console.error('Startup failed:', err);
    app.quit();
  }
});

function toggleWindow() {
  if (!win) return;
  if (win.isVisible()) {
    win.hide();
  } else {
    positionWindow();
    win.show();
    win.focus();
  }
}

function positionWindow() {
  const trayBounds = tray.getBounds();
  const winBounds  = win.getBounds();

  // Center under tray icon, just below the menu bar
  const x = Math.round(trayBounds.x + trayBounds.width / 2 - winBounds.width / 2);
  const y = Math.round(trayBounds.y + trayBounds.height + 4);

  win.setPosition(x, y, false);
}

app.on('window-all-closed', () => {
  // Keep running — it lives in the tray
});

app.on('before-quit', () => {
  if (win) { win.removeAllListeners('blur'); win.close(); }
});
