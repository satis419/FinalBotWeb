const path = require("path");
const fs = require("fs");
const express = require("express");
const { chromium, firefox, webkit } = require("playwright");

const app = express();
app.use(express.json({ limit: "2mb" }));

// Serve index.html from either /public or root folder
const publicDir = path.join(__dirname, "public");
if (fs.existsSync(publicDir)) {
  app.use(express.static(publicDir));
}
app.use(express.static(__dirname));

app.get("/", (req, res) => {
  const pubIndex = path.join(__dirname, "public", "index.html");
  if (fs.existsSync(pubIndex)) {
    return res.sendFile(pubIndex);
  }
  return res.sendFile(path.join(__dirname, "index.html"));
});

const PORT = process.env.PORT || 3000;

let state = {
  running: false,
  url: "https://example.com",
  tabCount: 2,
  refreshSec: 15,
  scrollSpeed: "medium",
  loop: true,
  rotateBrowsers: true,
  rotateDevices: true,
  proxies: [],
  activeRuns: 0,
  logs: []
};

let stopRequested = false;

const DEVICE_PROFILES = [
  {
    name: "iPhone 15 Pro",
    viewport: { width: 393, height: 852 },
    isMobile: true,
    hasTouch: true,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1"
  },
  {
    name: "Samsung Galaxy S24",
    viewport: { width: 360, height: 780 },
    isMobile: true,
    hasTouch: true,
    userAgent: "Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36"
  },
  {
    name: "Google Pixel 8",
    viewport: { width: 412, height: 915 },
    isMobile: true,
    hasTouch: true,
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36"
  },
  {
    name: "iPad Air",
    viewport: { width: 820, height: 1180 },
    isMobile: true,
    hasTouch: true,
    userAgent: "Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1"
  },
  {
    name: "Windows 11 Desktop",
    viewport: { width: 1366, height: 768 },
    isMobile: false,
    hasTouch: false,
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
  },
  {
    name: "MacBook Pro",
    viewport: { width: 1440, height: 900 },
    isMobile: false,
    hasTouch: false,
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15"
  }
];

const ENGINE_LIST = ["chromium", "firefox", "webkit"];

function addLog(msg) {
  const line = `[${new Date().toLocaleTimeString()}] ${msg}`;
  console.log(line);
  state.logs.unshift(line);
  if (state.logs.length > 100) state.logs.pop();
}

function parseProxy(raw) {
  if (!raw || typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.includes("://")) return { server: trimmed };
  const parts = trimmed.split(":");
  if (parts.length === 4) {
    return {
      server: `http://${parts[0]}:${parts[1]}`,
      username: parts[2],
      password: parts[3]
    };
  }
  return { server: `http://${trimmed}` };
}

function getEngineByName(name) {
  if (name === "firefox") return firefox;
  if (name === "webkit") return webkit;
  return chromium;
}

async function autoScrollPage(page, speed) {
  if (speed === "off") return;
  const step = speed === "fast" ? 500 : speed === "slow" ? 180 : 320;
  const delay = speed === "fast" ? 400 : speed === "slow" ? 900 : 600;
  await page.evaluate(
    async ({ step, delay }) => {
      for (let i = 0; i < 8; i++) {
        window.scrollBy({ top: step, behavior: "smooth" });
        await new Promise((r) => setTimeout(r, delay));
      }
      window.scrollTo({ top: 0, behavior: "smooth" });
    },
    { step, delay }
  ).catch(() => {});
}

async function runTabWorker(tabIndex) {
  const cycleOffset = Math.max(0, state.activeRuns - 1);
  const desiredEngine = state.rotateBrowsers
    ? ENGINE_LIST[(tabIndex + cycleOffset) % ENGINE_LIST.length]
    : "chromium";
  const device = state.rotateDevices
    ? DEVICE_PROFILES[(tabIndex + cycleOffset) % DEVICE_PROFILES.length]
    : DEVICE_PROFILES[0];
  const rawProxy = state.proxies.length
    ? state.proxies[(tabIndex + cycleOffset) % state.proxies.length]
    : null;
  const proxyConfig = parseProxy(rawProxy);

  let browser;
  let usedEngine = desiredEngine;
  try {
    try {
      browser = await getEngineByName(desiredEngine).launch({
        headless: true,
        proxy: proxyConfig
      });
    } catch (launchErr) {
      // Fallback to Chromium if Firefox/WebKit isn't installed
      usedEngine = "chromium";
      browser = await chromium.launch({
        headless: true,
        proxy: proxyConfig
      });
    }

    const context = await browser.newContext({
      viewport: device.viewport,
      userAgent: device.userAgent,
      isMobile: device.isMobile,
      hasTouch: device.hasTouch
    });
    const page = await context.newPage();

    let detectedIp = "Unknown";
    try {
      await page.goto("https://api.ipify.org?format=json", { waitUntil: "domcontentloaded", timeout: 10000 });
      const bodyText = await page.textContent("body");
      detectedIp = JSON.parse(bodyText || "{}").ip || "Unknown";
    } catch (e) {}

    addLog(`Tab ${tabIndex + 1} | ${usedEngine} | ${device.name} | Real IP: ${detectedIp}`);
    await page.goto(state.url, { waitUntil: "domcontentloaded", timeout: 30000 });
    await autoScrollPage(page, state.scrollSpeed);

    await page.waitForTimeout(state.refreshSec * 1000);
    await browser.close();
    addLog(`Tab ${tabIndex + 1} finished (${device.name} / ${detectedIp}).`);
  } catch (err) {
    addLog(`Tab ${tabIndex + 1} error (${usedEngine} / ${device.name}): ${err.message}`);
    if (browser) await browser.close().catch(() => {});
  }
}

async function mainLoop() {
  state.running = true;
  stopRequested = false;
  addLog("Backend 24/7 runner started with Browser + Device + Proxy rotation.");

  while (!stopRequested) {
    const count = Math.max(1, Math.min(20, Number(state.tabCount) || 2));
    state.activeRuns += 1;
    const workers = [];
    for (let i = 0; i < count; i++) {
      workers.push(runTabWorker(i));
    }
    await Promise.allSettled(workers);

    if (!state.loop || stopRequested) break;
    addLog(`Cycle ${state.activeRuns} finished. Next cycle in ${state.refreshSec}s...`);
    await new Promise((r) => setTimeout(r, state.refreshSec * 1000));
  }

  state.running = false;
  addLog("Backend runner stopped.");
}

app.post("/api/start", (req, res) => {
  const { url, tabCount, refreshSec, scrollSpeed, proxies, loop, rotateBrowsers, rotateDevices } = req.body || {};
  if (url) state.url = url;
  if (tabCount) state.tabCount = Math.max(1, Math.min(20, Number(tabCount) || 2));
  if (refreshSec) state.refreshSec = Math.max(3, Number(refreshSec) || 15);
  if (scrollSpeed) state.scrollSpeed = scrollSpeed;
  if (Array.isArray(proxies)) state.proxies = proxies;
  state.loop = loop !== false;
  state.rotateBrowsers = rotateBrowsers !== false;
  state.rotateDevices = rotateDevices !== false;

  if (!state.running) {
    mainLoop();
  }
  res.json({ ok: true, running: true });
});

app.post("/api/stop", (req, res) => {
  stopRequested = true;
  res.json({ ok: true, running: false });
});

app.get("/api/status", (req, res) => {
  res.json({
    running: state.running,
    activeRuns: state.activeRuns,
    url: state.url,
    tabCount: state.tabCount,
    proxyCount: state.proxies.length,
    logs: state.logs
  });
});

app.listen(PORT, "0.0.0.0", () => {
  addLog(`MultiTab Proxy Launcher UI + Backend live on port ${PORT}`);
});
