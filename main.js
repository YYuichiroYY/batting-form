const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

let libDir;
let videosDir;
let metaPath;

function ensureLib() {
  libDir = path.join(app.getPath('documents'), 'BattingFormLibrary');
  videosDir = path.join(libDir, 'videos');
  metaPath = path.join(libDir, 'metadata.json');
  fs.mkdirSync(videosDir, { recursive: true });
  if (!fs.existsSync(metaPath)) {
    fs.writeFileSync(metaPath, JSON.stringify({ videos: [] }, null, 2), 'utf8');
  }
}

function readMeta() {
  try {
    return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  } catch (e) {
    return { videos: [] };
  }
}

function writeMeta(meta) {
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8');
}

function entryWithUrl(entry) {
  const full = path.join(videosDir, entry.file);
  return { ...entry, url: pathToFileURL(full).href, exists: fs.existsSync(full) };
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1500,
    height: 950,
    autoHideMenuBar: true,
    title: 'バッティングフォーム',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true
    }
  });
  win.loadFile(path.join(__dirname, 'app', 'index.html'));
}

app.whenReady().then(() => {
  ensureLib();

  ipcMain.handle('lib:list', () => {
    const meta = readMeta();
    return meta.videos.map(entryWithUrl);
  });

  ipcMain.handle('lib:import', async () => {
    const result = await dialog.showOpenDialog({
      title: '動画をライブラリに追加',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '動画ファイル', extensions: ['mp4', 'mov', 'webm', 'm4v', 'mkv'] },
        { name: 'すべてのファイル', extensions: ['*'] }
      ]
    });
    if (result.canceled || result.filePaths.length === 0) return [];
    const meta = readMeta();
    const added = [];
    for (const src of result.filePaths) {
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      const ext = path.extname(src).toLowerCase();
      const destName = id + ext;
      fs.copyFileSync(src, path.join(videosDir, destName));
      let recordedAt = Date.now();
      try {
        recordedAt = fs.statSync(src).mtimeMs;
      } catch (e) { /* ignore */ }
      const entry = {
        id,
        file: destName,
        label: path.basename(src, ext),
        addedAt: Date.now(),
        recordedAt,
        fps: 30,
        markers: {},
        thumb: null
      };
      meta.videos.push(entry);
      added.push(entry);
    }
    writeMeta(meta);
    return added.map(entryWithUrl);
  });

  ipcMain.handle('lib:update', (e, id, patch) => {
    const meta = readMeta();
    const entry = meta.videos.find(v => v.id === id);
    if (!entry) return null;
    const allowed = ['label', 'fps', 'markers', 'thumb', 'recordedAt'];
    for (const key of allowed) {
      if (key in patch) entry[key] = patch[key];
    }
    writeMeta(meta);
    return entryWithUrl(entry);
  });

  ipcMain.handle('lib:delete', async (e, id) => {
    const meta = readMeta();
    const idx = meta.videos.findIndex(v => v.id === id);
    if (idx === -1) return false;
    const full = path.join(videosDir, meta.videos[idx].file);
    if (fs.existsSync(full)) {
      try {
        await shell.trashItem(full);
      } catch (err) {
        return false;
      }
    }
    meta.videos.splice(idx, 1);
    writeMeta(meta);
    return true;
  });

  ipcMain.handle('lib:openFolder', () => shell.openPath(libDir));

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
