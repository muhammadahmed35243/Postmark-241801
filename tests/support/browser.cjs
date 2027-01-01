// A small Chrome DevTools Protocol driver over Node's own WebSocket.
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const h = require("./harness.cjs");
const EDGE = [
  process.env.BROWSER_PATH,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
].find((p) => p && fs.existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch() {
  const profile = h.temp("edge-");
  const child = spawn(
    EDGE,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--remote-debugging-port=0",
      "--user-data-dir=" + profile,
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const portFile = path.join(profile, "DevToolsActivePort");
  let lines;
  for (let i = 0; i < 100; i++) {
    await sleep(100);
    if (fs.existsSync(portFile)) {
      lines = fs.readFileSync(portFile, "utf8").split("\n");
      if (lines[1]) break;
    }
  }
  const socket = new WebSocket(`ws://127.0.0.1:${lines[0]}${lines[1]}`);
  await new Promise((r, j) => {
    socket.onopen = r;
    socket.onerror = j;
  });
  let next = 0;
  const waiting = new Map(),
    errors = [];
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      m.error ? w.reject(Error(m.error.message)) : w.resolve(m.result);
    } else if (m.method === "Runtime.exceptionThrown")
      errors.push(
        m.params.exceptionDetails.exception?.description ??
          m.params.exceptionDetails.text,
      );
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++next;
      waiting.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  // Each call gives an independent profile: own storage and service worker.
  async function profilePage(url, width = 1366) {
    const { browserContextId } = await send("Target.createBrowserContext");
    const { targetId } = await send("Target.createTarget", {
      url: "about:blank",
      browserContextId,
    });
    const { sessionId } = await send("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    const cdp = (method, params) => send(method, params, sessionId);
    await cdp("Page.enable");
    await cdp("Runtime.enable");
    await cdp("Network.enable");
    await cdp("Emulation.setDeviceMetricsOverride", {
      width,
      height: 900,
      deviceScaleFactor: 1,
      mobile: width < 700,
    });
    const evaluate = async (expression) => {
      const r = await cdp("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (r.exceptionDetails)
        throw Error(r.exceptionDetails.exception?.description ?? "eval failed");
      return r.result.value;
    };
    const until = async (expression, what = expression) => {
      for (let i = 0; i < 100; i++) {
        if (await evaluate(expression).catch(() => false)) return;
        await sleep(100);
      }
      throw Error(
        "timed out waiting for " +
          what +
          "\n" +
          (await evaluate("document.body.innerText").catch(() => "")).slice(
            0,
            900,
          ),
      );
    };
    const q = (v) => JSON.stringify(v);
    const page = {
      cdp,
      evaluate,
      until,
      goto: (to) => cdp("Page.navigate", { url: to }),
      see: (text) =>
        until(`document.body.innerText.includes(${q(text)})`, "text " + text),
      click: async (text) => {
        const find = `[...document.querySelectorAll('button,a,summary')].find(b=>b.innerText.trim().startsWith(${q(text)}) && !b.disabled)`;
        await until(`!!(${find})`, "button " + text);
        await evaluate(`(${find}).click()`);
      },
      // set a React-controlled field
      fill: async (selector, value) => {
        await until(`!!document.querySelector(${q(selector)})`, selector);
        await evaluate(`(() => {
          const e = document.querySelector(${q(selector)});
          const proto = Object.getPrototypeOf(e);
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, ${q(value)});
          e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
        })()`);
      },
      login: async (desk) => {
        await page.fill("form select", desk);
        await page.fill("input[type=password]", desk + "-local");
        await page.click("Enter office");
        await page.see("/ " + desk);
      },
      offline: async (off) => {
        await cdp("Network.emulateNetworkConditions", {
          offline: off,
          latency: 0,
          downloadThroughput: -1,
          uploadThroughput: -1,
        });
      },
      reload: () => cdp("Page.reload"),
      shot: async (name) => {
        const { data } = await cdp("Page.captureScreenshot", {
          captureBeyondViewport: true,
        });
        fs.writeFileSync(
          `evidence/browser/${name}.png`,
          Buffer.from(data, "base64"),
        );
      },
    };
    await page.goto(url);
    return page;
  }
  return {
    page: profilePage,
    errors,
    stop: async () => {
      // the socket can close before Browser.close is answered
      await Promise.race([send("Browser.close").catch(() => {}), sleep(2000)]);
      socket.close();
      child.kill();
    },
  };
}
module.exports = { launch, sleep, EDGE };
