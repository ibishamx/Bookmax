// BookMax for Windows: an Electron window around the same web app.
// The API runs inside this process on 127.0.0.1 (never exposed to the network);
// data is kept in %APPDATA%\BookMax\data instead of Netlify Blobs.
import { app, BrowserWindow, shell, safeStorage, dialog } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const HOST = '127.0.0.1';
const PREFERRED_PORT = 47821; // fixed so the browser storage (saved bulk drafts) survives restarts

// Optional: BOOKMAX_DATA_DIR=<folder> keeps all data somewhere else (testing, or a second shop).
if (process.env.BOOKMAX_DATA_DIR) app.setPath('userData', path.resolve(process.env.BOOKMAX_DATA_DIR));

let win = null;
let origin = '';

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.whenReady().then(start).catch(fatal);
  app.on('window-all-closed', () => app.quit());
}

function fatal(err) {
  dialog.showErrorBox('BookMax could not start', String(err?.stack || err));
  app.exit(1);
}

/**
 * APP_SECRET signs logins and encrypts the saved courier API keys.
 * Generated once per computer and kept in %APPDATA%\BookMax\secret.bin, protected by Windows (DPAPI) when available.
 * Never regenerated automatically: a new secret would make the saved API keys unreadable.
 */
async function loadSecret() {
  const file = path.join(app.getPath('userData'), 'secret.bin');
  const save = async secret => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const data = (await safeStorage.isAsyncEncryptionAvailable())
      ? Buffer.concat([Buffer.from('SS1:'), await safeStorage.encryptStringAsync(secret)])
      : Buffer.from('PL1:' + secret);
    fs.writeFileSync(file, data);
  };
  if (fs.existsSync(file)) {
    const buf = fs.readFileSync(file);
    const tag = buf.subarray(0, 4).toString();
    if (tag === 'PL1:') return buf.subarray(4).toString('utf8');
    if (tag !== 'SS1:') throw new Error(`Unrecognised secret file: ${file}`);
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(buf.subarray(4));
    if (shouldReEncrypt) await save(result);
    return result;
  }
  const secret = crypto.randomBytes(32).toString('hex');
  await save(secret);
  return secret;
}

async function listen(startServer) {
  try {
    return await startServer({ root, port: PREFERRED_PORT, host: HOST });
  } catch (e) {
    if (e.code !== 'EADDRINUSE') throw e;
    return await startServer({ root, port: 0, host: HOST }); // fall back to any free port
  }
}

async function start() {
  process.env.APP_SECRET = await loadSecret();
  process.env.BOOKMAX_LOCAL_DIR = path.join(app.getPath('userData'), 'data');

  const { startServer } = await import('../scripts/serve.mjs');
  const server = await listen(startServer);
  origin = `http://${HOST}:${server.address().port}`;
  app.on('will-quit', () => server.close());

  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: 'BookMax',
    icon: path.join(root, 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, plugins: true },
  });
  win.maximize();
  win.once('ready-to-show', () => win.show());
  await win.loadURL(origin + '/');
}

const isInternal = url => url.startsWith(origin + '/') || url === origin || url.startsWith('blob:' + origin);

/** Slips/PDFs open in a BookMax window (with the built-in PDF viewer and Print); web links open in the normal browser. */
function guard(contents) {
  contents.setWindowOpenHandler(({ url }) => {
    if (isInternal(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1000, height: 850, autoHideMenuBar: true, title: 'BookMax',
          icon: path.join(root, 'build', 'icon.png'),
          webPreferences: { contextIsolation: true, sandbox: true, plugins: true },
        },
      };
    }
    if (/^(https?|mailto|tel):/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (isInternal(url)) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });
}

app.on('web-contents-created', (_e, contents) => {
  if (contents.getType() === 'window') guard(contents);
});
