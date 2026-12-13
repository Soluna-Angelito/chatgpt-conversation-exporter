/* npm test — the Node suite, then the browser pages in a headless Chrome or Edge.
   Uses the browser already installed (set CHROME to pick one) with a throwaway
   profile, and needs nothing from npm. */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const PAGES = ["test/storage.html?auto", "test/paste.html?auto"];
const PAGE_TIMEOUT_MS = 180_000;

const CHROME = [
    process.env.CHROME,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome", "/usr/bin/chromium",
].find(path => path && existsSync(path));

let report = () => {};
const server = createServer((request, response) => {
    if (request.method === "POST") {
        let body = "";
        request.on("data", part => { body += part; });
        request.on("end", () => { response.end(); report(JSON.parse(body)); });
        return;
    }
    const file = normalize(join(ROOT, decodeURIComponent(new URL(request.url, "http://x").pathname)));
    if (!file.startsWith(ROOT) || !existsSync(file)) { response.writeHead(404).end(); return; }
    const type = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8" }[extname(file)];
    response.writeHead(200, { "content-type": type ?? "application/octet-stream", "cache-control": "no-store" }).end(readFileSync(file));
});

async function runPage(page, port) {
    const profile = mkdtempSync(join(tmpdir(), "cce-test-"));
    const browser = spawn(CHROME, ["--headless=new", `--user-data-dir=${profile}`, "--no-first-run",
        "--disable-popup-blocking", `http://127.0.0.1:${port}/${page}`], { stdio: "ignore" });
    const result = await new Promise(done => {
        report = done;
        setTimeout(() => done({ pass: 0, fail: 1, failures: ["no result in time"] }), PAGE_TIMEOUT_MS).unref();
    });
    browser.kill();
    await new Promise(done => browser.exitCode === null && browser.signalCode === null ? browser.once("exit", done) : done());
    rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    console.log(`\n${page}: ${result.pass} passed, ${result.fail} failed`);
    for (const failure of result.failures) console.log(`  FAIL ${failure}`);
    return result.fail;
}

let failed = spawnSync(process.execPath, [join(ROOT, "test/exporter.js")], { stdio: "inherit" }).status ? 1 : 0;
if (!CHROME) {
    console.log("\nNo Chrome or Edge found: the browser tests were NOT run. Set CHROME to its path.");
    failed++;
} else {
    await new Promise(done => server.listen(0, "127.0.0.1", done));
    for (const page of PAGES.filter(name => !process.argv[2] || name.includes(process.argv[2]))) {
        failed += await runPage(page, server.address().port);
    }
    server.close();
}
process.exit(failed ? 1 : 0);
