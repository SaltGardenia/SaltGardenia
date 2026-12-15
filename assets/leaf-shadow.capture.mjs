// Capture frames from the WebGL leaf-shadow page via headless Chrome (CDP).
// usage: node capture.mjs <html> <outdir> [--w=1152 --h=864 --frames=96 --fps=30 --duration=8]
//
// The page renders nothing on its own; we drive window.renderAt(t) frame by
// frame and screenshot the canvas, which gives a deterministic sequence.
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname, basename } from "node:path";

const args = process.argv.slice(2);
const htmlPath = resolve(args[0]);
const outDir = resolve(args[1]);
const opt = Object.fromEntries(
  args.slice(2).filter((a) => a.startsWith("--")).map((a) => {
    const body = a.replace(/^--/, "");
    const eq = body.indexOf("=");
    return eq < 0 ? [body, "true"] : [body.slice(0, eq), body.slice(eq + 1)];
  })
);
const W = +(opt.w || 1152);
const H = +(opt.h || 864);
const FRAMES = +(opt.frames || 96);
const FPS = +(opt.fps || 30);
const DURATION = +(opt.duration || 8);
const EXTRA = opt.query ? "&" + opt.query : "";
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

mkdirSync(outDir, { recursive: true });
const userDir = mkdtempSync(join(tmpdir(), "chrome-leaf-"));
const proc = spawn(CHROME, [
  "--headless=new",
  "--use-gl=angle",
  "--use-angle=metal",
  "--enable-unsafe-swiftshader",
  "--ignore-gpu-blocklist",
  "--disable-gpu-sandbox",
  "--hide-scrollbars",
  "--allow-file-access-from-files",
  "--user-data-dir=" + userDir,
  "--remote-debugging-port=0",
  `--window-size=${W},${H}`,
  "about:blank",
], { stdio: ["ignore", "pipe", "pipe"] });

const wsUrl = await new Promise((res, rej) => {
  let buf = "";
  const t = setTimeout(() => rej(new Error("chrome timeout\n" + buf)), 40000);
  proc.stderr.on("data", (d) => {
    buf += d;
    const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
    if (m) { clearTimeout(t); res(m[1]); }
  });
  proc.on("exit", (c) => rej(new Error("chrome exited " + c + "\n" + buf)));
});
const httpBase = "http://" + wsUrl.replace(/^ws:\/\/([^/]+).*/, "$1");
const pages = await (await fetch(httpBase + "/json/list")).json();
const page = pages.find((p) => p.type === "page");

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  if (msg.id && pending.has(msg.id)) {
    const { res, rej } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
  }
};
const send = (method, params = {}) =>
  new Promise((res, rej) => {
    const n = ++id;
    pending.set(n, { res, rej });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
const evaluate = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error("eval: " + JSON.stringify(r.exceptionDetails));
  return r.result.value;
};

await send("Page.enable");
await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: false });

const url = "file://" + htmlPath + `?w=${W}&h=${H}${EXTRA}`;
await send("Page.navigate", { url });

// wait for webgl + texture
for (let i = 0; i < 200; i++) {
  await new Promise((r) => setTimeout(r, 150));
  const state = await evaluate(
    "window.__error ? ('ERR:'+window.__error) : (window.__ready && window.__ready() ? 'OK' : 'wait')"
  );
  if (state === "OK") break;
  if (String(state).startsWith("ERR:")) throw new Error(state);
  if (i === 199) throw new Error("page never became ready");
}

console.log(`URL ${url}\nrendering ${FRAMES} frames ${W}x${H}, ${FPS}fps, ${DURATION}s loop`);
for (let f = 0; f < FRAMES; f++) {
  const t = (f / FRAMES) * DURATION;
  // headless compositing needs a moment between drawing and screenshot, or it
  // captures the previous (cleared) frame
  const ok = await evaluate(`window.renderFrame(${t}) !== false`);
  if (!ok) throw new Error("renderFrame failed");
  await evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
  const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync(join(outDir, `f${String(f).padStart(4, "0")}.png`), Buffer.from(shot.data, "base64"));
  if (f % 8 === 0) console.log(" ", f, "/", FRAMES);
}

ws.close();
proc.kill();
setTimeout(() => { try { rmSync(userDir, { recursive: true, force: true }); } catch {} process.exit(0); }, 300);
