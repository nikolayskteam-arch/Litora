const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { createStore, chooseRoot } = require('./library-store.cjs');
const { SUPPORTED_FORMATS } = require('./storage-utils.cjs');

let mainWindow, dataRoot, store;
let rendererReady = false, closing = false, closeApproved = false, closeTimer = null;
async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 1050,
    minHeight: 680,
    show: false,
    backgroundColor: '#11151d',
    title: 'Litora',
    icon: path.join(__dirname, 'assets', 'litora.ico'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true
    }
  });
  rendererReady = false;
  closing = false;
  closeApproved = false;
  clearTimeout(closeTimer);
  closeTimer = null;
  mainWindow.on('close', event => {
    if (!rendererReady || closeApproved || mainWindow.webContents.isCrashed()) return;
    event.preventDefault();
    if (!closing) {
      closing = true;
      mainWindow.webContents.send('menu-action', 'prepare-close');
      closeTimer = setTimeout(() => {
        closeTimer = null;
        if (!closing || closeApproved || !mainWindow || mainWindow.isDestroyed()) return;
        void dialog.showMessageBox(mainWindow, {
          type:'warning',
          message:'Litora не ответила на запрос сохранения.',
          detail:'Можно подождать ещё или закрыть приложение без сохранения последних изменений.',
          buttons:['Подождать','Выйти без сохранения'],
          defaultId:0,
          cancelId:0
        }).then(result => {
          if (!closing || closeApproved || !mainWindow || mainWindow.isDestroyed()) return;
          if (result.response === 1) {
            closeApproved = true;
            mainWindow.close();
          } else {
            closing = false;
          }
        }).catch(error => {
          console.error('Close timeout dialog failed', error);
          closing = false;
        });
      }, 15000);
    }
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const target = new URL(url);
      if (target.protocol === 'https:' || target.protocol === 'http:') {
        void shell.openExternal(target.toString()).catch(err => console.error('External link failed', err));
      }
    } catch {}
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env.LITORA_DEV_SERVER_URL;
    try {
      if (devUrl && new URL(url).origin === new URL(devUrl).origin) return;
    } catch {}
    try {
      const requestedPath = path.resolve(fileURLToPath(url));
      const appEntry = path.resolve(__dirname, 'dist', 'index.html');
      if (requestedPath === appEntry) return;
    } catch {}
    event.preventDefault();
  });
  if (process.env.LITORA_DEV_SERVER_URL) {
    await mainWindow.loadURL(process.env.LITORA_DEV_SERVER_URL);
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    await mainWindow.loadFile(path.join(__dirname, 'dist', 'index.html'));
  }
  mainWindow.on('closed', () => { clearTimeout(closeTimer); closeTimer = null; mainWindow = null; });
}
function sendMenuAction(action) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('menu-action', action);
}
function installMenu() {
  const template = [
    {
      label: 'Файл',
      submenu: [
        { label: 'Добавить книги…', accelerator: 'CmdOrCtrl+O', click: () => sendMenuAction('open-books') },
        { type: 'separator' },
        { label: 'Импорт резервной копии…', click: () => sendMenuAction('import-backup') },
        { label: 'Экспорт резервной копии…', click: () => sendMenuAction('export-backup') },
        { type: 'separator' },
        { role: 'quit', label: 'Выход' }
      ]
    },
    {
      label: 'Чтение',
      submenu: [
        { label: 'Поиск', accelerator: 'CmdOrCtrl+F', click: () => sendMenuAction('focus-search') },
        { label: 'Создать закладку', accelerator: 'CmdOrCtrl+D', click: () => sendMenuAction('add-bookmark') },
        { label: 'Настройки чтения', click: () => sendMenuAction('open-settings') },
        { label: 'Полный экран', accelerator: 'F11', click: () => sendMenuAction('toggle-fullscreen') }
      ]
    },
    {
      label: 'Справка',
      submenu: [
        { label: 'О Litora', click: () => sendMenuAction('about') },
        { label: 'Показать папку данных', click: () => shell.openPath(dataRoot) }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });
  app.whenReady().then(start).catch(err => {
    dialog.showErrorBox('Litora — ошибка запуска', err?.message || String(err));
    app.quit();
  });
}

async function start() {
  dataRoot = await chooseRoot(process.env.PORTABLE_EXECUTABLE_DIR, path.join(app.getPath('userData'), 'LitoraData'));
  store = createStore(dataRoot);
  await store.init();
  function handle(channel, fn) {
    ipcMain.handle(channel, (event, ...args) => {
      if (!mainWindow || event.sender !== mainWindow.webContents ||
          event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('Недоступно в контексте книги');
      return fn(...args);
    });
  }
  handle('app:get-initial-data', async () => ({ ...(await store.snapshot()), dataRoot, version: app.getVersion() }));
  handle('app:get-storage-location', () => dataRoot);
  handle('app:renderer-ready', () => { rendererReady = true; });
  handle('app:close-ready', async error => {
    if (!closing) return;
    clearTimeout(closeTimer);
    closeTimer = null;
    if (error) {
      const result = await dialog.showMessageBox(mainWindow, {
        type: 'error', message: 'Не удалось сохранить библиотеку', detail: String(error),
        buttons: ['Вернуться в Litora', 'Выйти без сохранения'], defaultId: 0, cancelId: 0
      });
      if (result.response !== 1) { closing = false; return; }
    }
    closeApproved = true;
    mainWindow.close();
  });
  handle('books:pick', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Добавить книги в Litora', properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Электронные книги', extensions: [...SUPPORTED_FORMATS] }, { name: 'Все файлы', extensions: ['*'] }]
    });
    return result.canceled ? null : store.addFiles(result.filePaths);
  });
  handle('books:read', id => store.readBook(id));
  handle('state:save', payload => store.save(payload));
  handle('books:delete', (id, generation) => Number.isInteger(generation) && store.remove(id, generation, true));
  handle('books:restore', (token, generation) => store.restoreRemoved(token, generation));
  handle('backup:export', async () => {
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Экспорт библиотеки Litora',
      defaultPath: `Litora-Backup-${new Date().toISOString().slice(0,10)}.zip`,
      filters: [{ name: 'Архив Litora', extensions: ['zip'] }]
    });
    return !result.canceled && result.filePath && store.exportZip(result.filePath);
  });
  handle('backup:import', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Импорт библиотеки Litora', properties: ['openFile'],
      filters: [{ name: 'Архив Litora', extensions: ['zip'] }]
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const source = result.filePaths[0];
    const preview = await store.inspectImportZip(source);
    const conflicts = preview.conflicts.length;
    const duplicates = preview.duplicates;
    const matches = conflicts || duplicates;
    const details = [];
    if (matches) {
      details.push('При объединении сохранятся местные позиции, заметки и коллекции. Новые закладки добавятся только к тому же тексту. Перед объединением будет создан ZIP для отката.');
      if (conflicts) details.push('При замене совпавшие записи будут взяты из архива. При объединении другие версии книг будут пропущены.');
      if (duplicates) details.push(`Одинаковых файлов с разными записями: ${duplicates}. Их можно объединить или оставить отдельными книгами.`);
      if (preview.mixedDates) details.push('Часть времени чтения указана без дат. Чтобы не считать одно чтение дважды, при объединении таких записей сохранится больший итог.');
    } else details.push('Книги из архива будут добавлены в библиотеку.');
    const buttons = [matches ? 'Объединить и сохранить местные данные' : 'Импортировать'];
    const keep = duplicates ? buttons.push('Оставить копии отдельно') - 1 : -1;
    const replace = conflicts ? buttons.push('Заменить совпавшие записи') - 1 : -1;
    const cancelId = buttons.push('Отмена') - 1;
    const choice = await dialog.showMessageBox(mainWindow, {
      type: matches ? 'warning' : 'question',
      message: `В архиве книг: ${preview.books}. Совпадает по идентификатору: ${conflicts}.`,
      detail: details.join('\n\n'),
      checkboxLabel: 'Восстановить общие настройки чтения из архива',
      checkboxChecked: preview.empty,
      buttons, defaultId:0, cancelId
    });
    if (choice.response === cancelId) return null;
    return store.importZip(source, {
      conflictStrategy: choice.response === replace ? 'replace' : 'merge',
      keepCopies: choice.response === keep,
      restoreSettings: choice.checkboxChecked
    });
  });
  handle('app:show-data-folder', async () => {
    const error = await shell.openPath(dataRoot);
    if (error) throw new Error(error);
  });
  handle('app:version', () => app.getVersion());
  installMenu();
  await createWindow();
  app.on('activate', async () => {
    if (BrowserWindow.getAllWindows().length === 0) await createWindow();
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
