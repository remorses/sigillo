// End-to-end test of `provider.lua` with the real `fnox` binary against a local HTTP server
// implementing the exact Remy Secrets `/api/v0/projects/:p/environments/:e/secrets` contract.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const TOKEN = "test-remy-secrets-token-123";
const store = new Map<string, string>([
  ["CLOUDFLARE_API_TOKEN", "cf-token-abc"],
  ["BETTER_AUTH_SECRET", "auth-secret-xyz"],
]);
let batchCalls = 0;

const server = Bun.serve({
  port: 0,
  async fetch(req) {
    if (req.headers.get("authorization") !== `Bearer ${TOKEN}`) {
      return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
    }
    const url = new URL(req.url);
    const prefix = "/api/v0/projects/remy-id/environments/staging/secrets";
    if (url.pathname === `${prefix}/download` && url.searchParams.get("format") === "json") {
      batchCalls++;
      return Response.json(Object.fromEntries(store.entries()));
    }
    if (url.pathname === prefix && req.method === "POST") {
      const body = (await req.json()) as { name?: string; value?: string };
      if (!body.name || body.value === undefined) {
        return new Response("bad request", { status: 400 });
      }
      store.set(body.name, body.value);
      return Response.json({ name: body.name });
    }
    if (url.pathname.startsWith(`${prefix}/`) && req.method === "GET") {
      const name = decodeURIComponent(url.pathname.slice(prefix.length + 1));
      const val = store.get(name);
      if (val === undefined) {
        return new Response("not found", { status: 404 });
      }
      return Response.json({ name, value: val });
    }
    return new Response("not found", { status: 404 });
  },
});

const dir = mkdtempSync(join(tmpdir(), "fnox-remy-secrets-"));
const configPath = join(dir, "fnox.toml");
writeFileSync(
  configPath,
  `
[providers.remy]
type = "lua"
plugin = "${join(ROOT, "provider.lua")}"
options = { url = "http://127.0.0.1:${server.port}", project = "remy-id", env = "staging" }

[secrets]
CLOUDFLARE_API_TOKEN = { provider = "remy", value = "CLOUDFLARE_API_TOKEN" }
BETTER_AUTH_SECRET = { provider = "remy", value = "BETTER_AUTH_SECRET" }
MISSING_OPT = { provider = "remy", value = "MISSING_OPT", if_missing = "ignore" }
`.trimStart(),
);

async function runFnox(args: Array<string>, token = TOKEN) {
  const proc = Bun.spawn(["fnox", "--no-daemon", "-c", configPath, ...args], {
    cwd: dir,
    env: { ...process.env, REMY_SECRETS_TOKEN: token },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, out: out.trim(), err: err.trim() };
}

function assert(cond: boolean, msg: string) {
  if (!cond) {
    throw new Error(`FAIL: ${msg}`);
  }
}

try {
  // 1. fnox provider test
  const tested = await runFnox(["provider", "test", "remy"]);
  assert(tested.code === 0, `provider test failed: ${tested.err}`);
  console.log("ok   fnox provider test");

  // 2. fnox get (single secret)
  const got = await runFnox(["get", "CLOUDFLARE_API_TOKEN"]);
  assert(got.code === 0 && got.out === "cf-token-abc", `get failed: ${got.out} / ${got.err}`);
  console.log("ok   fnox get CLOUDFLARE_API_TOKEN");

  // 3. fnox exec (batch download in one HTTP call)
  batchCalls = 0;
  const execd = await runFnox([
    "exec",
    "--",
    "sh",
    "-c",
    'printf "%s|%s|%s" "$CLOUDFLARE_API_TOKEN" "$BETTER_AUTH_SECRET" "${MISSING_OPT:-unset}"',
  ]);
  assert(
    execd.code === 0 && execd.out === "cf-token-abc|auth-secret-xyz|unset",
    `exec failed: ${execd.out} / ${execd.err}`,
  );
  assert(batchCalls === 1, `expected 1 batch download call, got ${batchCalls}`);
  console.log("ok   fnox exec (single batch HTTP call, missing optional ignored)");

  // 4. fnox set (put hook writes to remy-secrets)
  const setRes = await runFnox(["set", "NEW_KEY", "new-val-999", "--provider", "remy"]);
  assert(setRes.code === 0, `set failed: ${setRes.out} / ${setRes.err}`);
  assert(store.get("NEW_KEY") === "new-val-999", `store did not receive NEW_KEY`);
  console.log("ok   fnox set NEW_KEY");

  // 5. bad token triggers auth_error
  const bad = await runFnox(["get", "CLOUDFLARE_API_TOKEN"], "wrong-token");
  assert(bad.code !== 0, "expected bad token to fail");
  console.log("ok   invalid token rejected cleanly");

  console.log("\nALL FNOX PLUGIN TESTS PASS");
} finally {
  server.stop(true);
  rmSync(dir, { recursive: true, force: true });
}
