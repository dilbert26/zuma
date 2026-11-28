import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { environment } from "../../scripts/security/scan-secrets.mjs";

/** Perfil efímero: nunca conecta con el navegador o las cookies del propietario. */
export async function launchBrowser(origin) {
  assert.equal(new URL(origin).hostname, "127.0.0.1");
  const directory = await mkdtemp(path.join(tmpdir(), "zuma-launch-browser-"));
  const profile = path.join(directory, "profile");
  await mkdir(profile);
  const child = spawn(
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    [
      "--headless",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-sync",
      "--disable-background-networking",
      "--no-proxy-server",
      "--remote-debugging-port=0",
      "--remote-debugging-address=127.0.0.1",
      "--user-data-dir=" + profile,
      "about:blank",
    ],
    {
      cwd: directory,
      env: environment(directory),
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
      shell: false,
    },
  );
  let diagnostic = "",
    ws;
  child.stderr.on("data", (b) => {
    diagnostic = (diagnostic + b.toString("utf8")).slice(-8192);
  });
  const exit = new Promise((resolve) => {
    child.once("close", resolve);
    child.once("error", () => resolve(null));
  });
  const pending = new Map();
  let serial = 0;
  const responses = [],
    exceptions = [];
  async function close() {
    if (ws?.readyState === WebSocket.OPEN) {
      await call("Browser.close").catch(() => {});
    }
    if (child.exitCode === null && child.pid) {
      try {
        execFileSync(
          path.join(process.env.SystemRoot, "System32/taskkill.exe"),
          ["/PID", String(child.pid), "/T", "/F"],
          { windowsHide: true, stdio: "ignore" },
        );
      } catch {}
    }
    await exit;
    ws?.close();
    for (const task of pending.values()) {
      clearTimeout(task.timer);
      task.reject(new Error("browser_closed"));
    }
    pending.clear();
    assert.equal(path.dirname(directory), tmpdir());
    assert(path.basename(directory).startsWith("zuma-launch-browser-"));
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
  function call(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++serial;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("browser_protocol_timeout"));
      }, 20000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await call("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    assert(!result.exceptionDetails, "browser_expression_failed");
    return result.result.value;
  }
  async function wait(expression, label = "condition") {
    const start = Date.now();
    while (Date.now() - start < 25000) {
      if (await evaluate(expression)) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error("browser_condition_not_met:" + label);
  }
  try {
    let port;
    for (let i = 0; i < 60; i++) {
      const match = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(diagnostic);
      if (match) {
        port = Number(match[1]);
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert(port >= 1024 && port <= 65535, "browser_endpoint_unavailable");
    const pages = await (
      await fetch("http://127.0.0.1:" + port + "/json/list", { signal: AbortSignal.timeout(5000) })
    ).json();
    const page = pages.find((p) => p.type === "page" && p.url === "about:blank");
    assert(page?.webSocketDebuggerUrl.startsWith("ws://127.0.0.1:" + port + "/devtools/page/"));
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", () => reject(new Error("browser_socket_unavailable")), {
        once: true,
      });
    });
    ws.addEventListener("message", (e) => {
      const message = JSON.parse(e.data),
        task = pending.get(message.id);
      if (message.method === "Network.responseReceived") {
        const value = message.params.response,
          url = new URL(value.url);
        if (url.origin === origin && url.pathname.startsWith("/api/shop/")) {
          responses.push({ path: url.pathname, status: value.status });
        }
      }
      if (message.method === "Runtime.exceptionThrown") {
        exceptions.push(message.params.exceptionDetails.exception?.className ?? "Error");
      }
      if (!task) {
        return;
      }
      pending.delete(message.id);
      clearTimeout(task.timer);
      if (message.error) {
        task.reject(new Error("browser_protocol_failed"));
      } else {
        task.resolve(message.result);
      }
    });
    await call("Page.enable");
    await call("Network.enable");
    await call("Runtime.enable");
    await call("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: true,
    });
    return {
      evaluate,
      async diagnose() {
        return {
          responses,
          exceptions,
          page: await evaluate(
            "({path:location.pathname,cart:!!document.querySelector('.shop-cart-line'),checkout:!!document.querySelector('.shop-checkout-grid'),receipt:document.body.textContent.includes('SOLICITUD REGISTRADA'),added:document.body.textContent.includes('Añadido a tu carrito')})",
          ),
        };
      },
      wait,
      close,
      async navigate(route) {
        assert(route.startsWith("/") && !route.startsWith("//"));
        await call("Page.navigate", { url: origin + route });
        await wait("document.readyState==='complete'&&!!document.querySelector('main')");
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
