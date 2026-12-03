/**
 * Checks for where the recorder sends recordings: the server address, its
 * validation, the popup's reachability line, and that nothing from the old
 * hosted, signed-in design is left in the shipped files.
 *
 * Plain Node with a stub for `chrome.storage.local` and `fetch`; no browser.
 * Run by `pnpm extension:verify`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const EXTENSION = dirname(dirname(fileURLToPath(import.meta.url)));

const failures = [];
const check = (name, ok, detail = "") => {
  console.log(`  ${ok ? "pass" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(name);
};

// -- Stubs ----------------------------------------------------------------------

const store = new Map();
globalThis.chrome = {
  storage: {
    local: {
      async get(key) {
        return store.has(key) ? { [key]: store.get(key) } : {};
      },
      async set(values) {
        for (const [key, value] of Object.entries(values)) store.set(key, value);
      },
    },
  },
};

let fetchImpl = async () => {
  throw new Error("fetch was not stubbed");
};
globalThis.fetch = (...args) => fetchImpl(...args);

// connection.js has no package.json beside it, so import it as the module it is.
const { getServerOrigin, setServerOrigin, serverStatus, apiFetch } = await import(
  pathToFileURL(join(EXTENSION, "connection.js")).href
);

// -- Server origin ---------------------------------------------------------------

check("defaults to http://localhost:8080", (await getServerOrigin()) === "http://localhost:8080");

await setServerOrigin("http://192.168.1.10:8080/");
check("trailing slash is dropped", (await getServerOrigin()) === "http://192.168.1.10:8080", await getServerOrigin());

await setServerOrigin("https://veyso.example.com/projects/abc/?x=1");
check("only the origin is kept", (await getServerOrigin()) === "https://veyso.example.com");

await setServerOrigin("http://192.168.1.10:8080/");
for (const bad of ["ftp://x", "not a url", "", "javascript:alert(1)"]) {
  const rejected = await setServerOrigin(bad).then(
    () => false,
    () => true,
  );
  check(`rejects ${JSON.stringify(bad)}`, rejected);
}
check("a rejected address leaves the saved one alone", (await getServerOrigin()) === "http://192.168.1.10:8080");

// -- Requests --------------------------------------------------------------------

{
  let seen;
  fetchImpl = async (url, init) => {
    seen = { url, init };
    return new Response(JSON.stringify({ id: "p1" }), { status: 200 });
  };
  const created = await apiFetch("/api/projects", { method: "POST" });
  check("API calls are built from the saved origin", seen.url === "http://192.168.1.10:8080/api/projects", seen.url);
  check("no credential header is sent", !new Headers(seen.init.headers ?? {}).has("x-veyso-token"));
  check("the response body is returned", created.id === "p1");
}

// -- Popup status ----------------------------------------------------------------

{
  let requested;
  fetchImpl = async (url) => {
    requested = url;
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const up = await serverStatus("http://localhost:8080");
  check("pings /api/recorder/ping", requested === "http://localhost:8080/api/recorder/ping", requested);
  check("reachable: Sending to <origin>", up.reachable && up.text === "Sending to http://localhost:8080", up.text);

  fetchImpl = async () => {
    throw new TypeError("Failed to fetch");
  };
  const down = await serverStatus("http://localhost:9");
  check(
    "ping fails: Can't reach Veyso at <origin>",
    !down.reachable && down.text === "Can't reach Veyso at http://localhost:9. Is it running?",
    down.text,
  );

  fetchImpl = async () => new Response("nope", { status: 502 });
  const bad = await serverStatus("http://localhost:8080");
  check("a non-2xx ping counts as unreachable", !bad.reachable && bad.text.startsWith("Can't reach Veyso at"));

  // An address that accepts the connection and never answers (a firewall that
  // drops, a wedged server) must not leave the popup saying nothing forever.
  let signal;
  fetchImpl = (_url, init) => {
    signal = init?.signal;
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal.reason));
    });
  };
  const pending = serverStatus("http://10.255.255.1:8080", 50);
  const hung = await Promise.race([
    pending,
    new Promise((resolve) => setTimeout(() => resolve("still waiting"), 1000)),
  ]);
  check(
    "a ping that never answers resolves unreachable",
    hung !== "still waiting" && !hung.reachable && hung.text.startsWith("Can't reach Veyso at"),
    String(hung?.text ?? hung),
  );

  fetchImpl = async (_url, init) => {
    signal = init?.signal;
    return new Response("{}", { status: 200 });
  };
  await serverStatus("http://localhost:8080");
  check("the ping carries a timeout by default", signal instanceof AbortSignal);
}

// -- Nothing left of the hosted, signed-in design ---------------------------------

// Written in pieces so this file does not trip its own scan.
const FORBIDDEN = [
  ["the hosted address", new RegExp(["app", "veyso", "io"].join("\\."))],
  ["the token header", new RegExp(["x", "veyso", "token"].join("-"))],
  ["sign-in wording", new RegExp(["sign", "in"].join("\\s?-?"), "i")],
  ["sign-out wording", new RegExp(["sign", "out"].join("\\s?-?"), "i")],
];
const TEXT = new Set([".js", ".mjs", ".html", ".css", ".json", ".md", ".svg"]);
// store/ is listing copy and keeps its history; node_modules is not ours.
const SKIP = new Set(["store", "node_modules"]);

function* files(dir) {
  for (const entry of readdirSync(dir)) {
    if (SKIP.has(entry)) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (TEXT.has(extname(path))) yield path;
  }
}

const SELF = fileURLToPath(import.meta.url);
for (const [label, pattern] of FORBIDDEN) {
  const hits = [...files(EXTENSION)].filter((path) => path !== SELF && pattern.test(readFileSync(path, "utf8")));
  check(
    `no shipped file mentions ${label}`,
    hits.length === 0,
    hits.map((path) => relative(EXTENSION, path)).join(", "),
  );
}

console.log(
  failures.length === 0 ? "\nserver origin checks passed" : `\n${failures.length} FAILED: ${failures.join(", ")}`,
);
process.exit(failures.length === 0 ? 0 : 1);
