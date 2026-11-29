const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage } = require("electron");
const path = require("path");
const fs = require("fs");
const { exec } = require("child_process");
const { autoUpdater } = require("electron-updater");

let mainWindow = null;
let tray = null;
let isQuitting = false;

const dataFilePath = path.join(app.getPath("userData"), "aether-chrono-data.json");

const defaultData = {
  settings: {
    pollIntervalSec: 3,
    browsers: ["chrome", "opera"],
    startWithWindows: false
  },
  games: ["League of Legends.exe", "Terraria.exe", "StarRail.exe", "Wuthering Waves.exe"],
  sessions: [] // { id, appName, category: 'GAME' | 'BROWSER', detail, startTime, endTime, durationSec }
};

function loadData() {
  try {
    if (!fs.existsSync(dataFilePath)) {
      fs.writeFileSync(dataFilePath, JSON.stringify(defaultData, null, 2), "utf8");
      return structuredClone(defaultData);
    }
    const raw = fs.readFileSync(dataFilePath, "utf8");
    return { ...structuredClone(defaultData), ...JSON.parse(raw) };
  } catch {
    return structuredClone(defaultData);
  }
}

function saveData(data) {
  fs.writeFileSync(dataFilePath, JSON.stringify(data, null, 2), "utf8");
}

let appData = loadData();
let activeSession = null;
let liveActivity = {
  status: "IDLE",
  category: "NONE",
  appName: "Standby / No Target Detected",
  detail: "กำลังสแกนโปรเซสเกมและหน้าต่างเบราว์เซอร์...",
  currentSessionSec: 0
};

// สร้างไอคอน 16x16 แบบเบสิกในตัว (กันพังกรณีไม่ใส่ไฟล์รูปไอคอนแยก)
function createFallbackIcon() {
  const pngBase64 =
    "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAKUlEQVQ4T2NkYGD4z0ABYBw1gGg0gNGACQYGBgZGRgYGBgZGRgYGBgYAAI8AAX2r7vQAAAAASUVORK5CYII=";
  return nativeImage.createFromDataURL(`data:image/png;base64,${pngBase64}`);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: "#070B0A",
    show: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, "src", "index.html"));

  // กด X แล้วไม่ปิดแอป แต่ซ่อนลงไปทำงานเบื้องหลังแทน
  mainWindow.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

function createTray() {
  const icon = createFallbackIcon();
  tray = new Tray(icon);
  tray.setToolTip("AETHER // CHRONO (Running in Background)");

  const contextMenu = Menu.buildFromTemplate([
    {
      label: "เปิดหน้าต่างหลัก (Open AETHER // CHRONO)",
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      }
    },
    { type: "separator" },
    {
      label: "ออกจากโปรแกรมถาวร (Quit App)",
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(contextMenu);
  tray.on("double-click", () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

// ตรวจจับโปรเซสเกม และหน้าต่าง/แท็บเบราว์เซอร์บน Windows
function scanWindowsActivity() {
  return new Promise((resolve) => {
    if (process.platform !== "win32") {
      resolve(null);
      return;
    }

    const psCommand = `
      $procs = Get-Process | Select-Object -ExpandProperty ProcessName -Unique;
      Add-Type @"
        using System;
        using System.Runtime.InteropServices;
        using System.Text;
        public class WinApi {
          [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
          [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
        }
"@;
      $hwnd = [WinApi]::GetForegroundWindow();
      $sb = New-Object System.Text.StringBuilder 512;
      [void][WinApi]::GetWindowText($hwnd, $sb, $sb.Capacity);
      @{
        processes = $procs;
        foregroundTitle = $sb.ToString()
      } | ConvertTo-Json -Compress
    `;

    exec(`powershell -NoProfile -Command "${psCommand.replace(/\r?\n/g, " ")}"`, { timeout: 2500 }, (err, stdout) => {
      if (err || !stdout) {
        resolve(null);
        return;
      }
      try {
        resolve(JSON.parse(stdout.trim()));
      } catch {
        resolve(null);
      }
    });
  });
}

function commitActiveSession(nowMs) {
  if (!activeSession) return;
  const durationSec = Math.floor((nowMs - activeSession.startTime) / 1000);
  if (durationSec >= 3) {
    appData.sessions.unshift({
      id: `${nowMs}-${Math.random().toString(36).slice(2, 7)}`,
      appName: activeSession.appName,
      category: activeSession.category,
      detail: activeSession.detail,
      startTime: activeSession.startTime,
      endTime: nowMs,
      durationSec
    });
    if (appData.sessions.length > 2000) {
      appData.sessions = appData.sessions.slice(0, 2000);
    }
    saveData(appData);
  }
  activeSession = null;
}

async function tickTracker() {
  const now = Date.now();
  const snap = await scanWindowsActivity();

  let detected = null;

  if (snap) {
    const procSet = new Set((snap.processes || []).map((p) => `${p.toLowerCase()}.exe`));
    const matchedGame = appData.games.find((g) => procSet.has(g.trim().toLowerCase()));

    if (matchedGame) {
      detected = {
        category: "GAME",
        appName: matchedGame,
        detail: snap.foregroundTitle || `Active Process: ${matchedGame}`
      };
    } else {
      const title = (snap.foregroundTitle || "").trim();
      const lowerTitle = title.toLowerCase();
      const browserKeys = appData.settings.browsers || ["chrome", "opera"];
      const hitBrowser = browserKeys.find(
        (b) => lowerTitle.includes("chrome") || lowerTitle.includes("opera") || lowerTitle.includes(b.toLowerCase())
      );

      if (hitBrowser && title) {
        const cleanTitle = title
          .replace(/\s*-\s*(Google Chrome|Opera GX|Opera).*$/i, "")
          .trim() || "Active Browser Tab";
        const browserLabel = lowerTitle.includes("opera") ? "Opera / Opera GX" : "Google Chrome";
        detected = {
          category: "BROWSER",
          appName: browserLabel,
          detail: cleanTitle
        };
      }
    }
  }

  if (detected) {
    const isSameTarget =
      activeSession &&
      activeSession.category === detected.category &&
      activeSession.appName === detected.appName &&
      activeSession.detail === detected.detail;

    if (!isSameTarget) {
      commitActiveSession(now);
      activeSession = {
        ...detected,
        startTime: now
      };
    }

    liveActivity = {
      status: "TRACKING",
      category: detected.category,
      appName: detected.appName,
      detail: detected.detail,
      currentSessionSec: Math.floor((now - activeSession.startTime) / 1000)
    };
  } else {
    commitActiveSession(now);
    liveActivity = {
      status: "IDLE",
      category: "NONE",
      appName: "Standby / No Target Detected",
      detail: "กำลังสแกนโปรเซสเกมและหน้าต่างเบราว์เซอร์...",
      currentSessionSec: 0
    };
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("tracker-update", {
      liveActivity,
      sessions: appData.sessions,
      games: appData.games,
      settings: appData.settings
    });
  }
}

// IPC Handlers สำหรับหน้า UI
ipcMain.handle("get-state", () => ({
  liveActivity,
  sessions: appData.sessions,
  games: appData.games,
  settings: appData.settings,
  version: app.getVersion()
}));

ipcMain.handle("add-game-process", (_e, exeName) => {
  const cleaned = (exeName || "").trim();
  if (!cleaned) return appData.games;
  const normalized = cleaned.toLowerCase().endsWith(".exe") ? cleaned : `${cleaned}.exe`;
  if (!appData.games.some((g) => g.toLowerCase() === normalized.toLowerCase())) {
    appData.games.push(normalized);
    saveData(appData);
  }
  return appData.games;
});

ipcMain.handle("remove-game-process", (_e, exeName) => {
  appData.games = appData.games.filter((g) => g !== exeName);
  saveData(appData);
  return appData.games;
});

ipcMain.handle("update-settings", (_e, newSettings) => {
  appData.settings = { ...appData.settings, ...newSettings };
  app.setLoginItemSettings({ openAtLogin: Boolean(appData.settings.startWithWindows) });
  saveData(appData);
  return appData.settings;
});

ipcMain.handle("check-for-updates", async () => {
  if (!app.isPackaged) {
    return { ok: false, message: "โหมดพัฒนา (Dev) ยังไม่แพ็กตัวติดตั้ง — ระบบอัปเดตจริงจะทำงานเมื่อ Build เป็น .exe" };
  }
  try {
    const result = await autoUpdater.checkForUpdates();
    return { ok: true, updateInfo: result?.updateInfo || null };
  } catch (err) {
    return { ok: false, message: err.message || "ตรวจสอบอัปเดตไม่สำเร็จ" };
  }
});

autoUpdater.on("update-available", (info) => {
  mainWindow?.webContents.send("update-status", { state: "available", version: info.version });
  autoUpdater.downloadUpdate();
});

autoUpdater.on("update-not-available", () => {
  mainWindow?.webContents.send("update-status", { state: "up-to-date" });
});

autoUpdater.on("update-downloaded", () => {
  mainWindow?.webContents.send("update-status", { state: "downloaded" });
  setTimeout(() => autoUpdater.quitAndInstall(), 1500);
});

app.whenReady().then(() => {
  createWindow();
  createTray();
  tickTracker();

  setInterval(() => {
    const intervalMs = Math.max(2, Number(appData.settings.pollIntervalSec) || 3) * 1000;
    tickTracker(intervalMs);
  }, 3000);
});

app.on("before-quit", () => {
  isQuitting = true;
  commitActiveSession(Date.now());
});