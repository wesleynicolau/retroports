import fs from "node:fs/promises";

const source = JSON.parse(await fs.readFile("data/browser-ports.json", "utf8"));
const games = source.games ?? [];
const concurrency = 10;
const timeoutMs = 15000;
const queue = [];
for (const game of games) {
  const ports = (game.ports ?? []).filter(p => typeof p.play === "string" && /^https?:\/\//i.test(p.play));
  for (const port of ports) queue.push({ game, port });
}
const results = new Array(queue.length);
let cursor = 0;

async function inspect(item) {
  const started = Date.now();
  try {
    const response = await fetch(item.port.play, {
      method: "GET",
      redirect: "follow",
      headers: { Range: "bytes=0-0", "User-Agent": "RetroBox-Catalog-Audit/1.0" },
      signal: AbortSignal.timeout(timeoutMs)
    });
    const status = response.status;
    const finalUrl = response.url;
    const xfo = response.headers.get("x-frame-options") ?? "";
    const csp = response.headers.get("content-security-policy") ?? "";
    const frameAncestors = csp.match(/(?:^|;)\s*frame-ancestors\s+([^;]+)/i)?.[1] ?? "";
    const blocked = /^(deny|sameorigin)$/i.test(xfo.trim()) ||
      (frameAncestors && !/\*/.test(frameAncestors) && !/https?:\/\/retroports\.github\.io/i.test(frameAncestors));
    await response.body?.cancel().catch(() => {});
    return {
      id: item.game.id, title: item.game.title, label: item.port.label,
      url: item.port.play, finalUrl, httpStatus: status,
      endpoint: status >= 200 && status < 400 ? "reachable" : "http-error",
      iframe: blocked ? "blocked-by-response-policy" : "not-proven",
      xFrameOptions: xfo || null, frameAncestors: frameAncestors || null,
      elapsedMs: Date.now() - started
    };
  } catch (error) {
    return {
      id: item.game.id, title: item.game.title, label: item.port.label,
      url: item.port.play, endpoint: "unreachable-or-timeout",
      iframe: "not-tested", error: String(error?.message ?? error),
      elapsedMs: Date.now() - started
    };
  }
}

async function worker() {
  while (true) {
    const index = cursor++;
    if (index >= queue.length) return;
    results[index] = await inspect(queue[index]);
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));

const summary = {
  generatedAt: new Date().toISOString(),
  catalogEntries: games.length,
  entriesWithDirectUrl: games.filter(g => (g.ports ?? []).some(p => p.play)).length,
  entriesWithoutDirectUrl: games.filter(g => !(g.ports ?? []).some(p => p.play)).length,
  toolEntries: games.filter(g => g.category === "tools").length,
  libraryEntries: games.filter(g => g.category === "libraries").length,
  urlsTested: results.length,
  reachable: results.filter(r => r.endpoint === "reachable").length,
  httpErrors: results.filter(r => r.endpoint === "http-error").length,
  unreachableOrTimeout: results.filter(r => r.endpoint === "unreachable-or-timeout").length,
  iframePolicyBlocked: results.filter(r => r.iframe === "blocked-by-response-policy").length,
  iframeNotProven: results.filter(r => r.iframe === "not-proven").length,
  note: "Reachability and response headers do not prove that a game boots, is licensed for redistribution, or works inside every browser. Each title still needs an actual launch test."
};
await fs.writeFile("catalog-audit.json", JSON.stringify({ summary, results }, null, 2));
console.log(JSON.stringify(summary, null, 2));
