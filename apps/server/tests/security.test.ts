import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import * as security from "../src/security.js";
import { SessionStore } from "../src/sessions.js";

type Cleanup = () => Promise<void> | void;
const cleanups: Cleanup[] = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function listen(handler: http.RequestListener): Promise<number> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      cleanups.push(
        () =>
          new Promise<void>((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      );
      resolve((server.address() as { port: number }).port);
    });
  });
}

/** Raw request: fetch() normalizes paths and forbids setting Host/Origin. */
function raw(
  port: number,
  opts: {
    method?: string;
    path: string;
    headers?: Record<string, string>;
    body?: string;
  },
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method: opts.method ?? "GET",
        path: opts.path,
        headers: opts.headers,
      },
      (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    req.end(opts.body);
  });
}

const json = { "Content-Type": "application/json" };
const chat = (content: unknown) =>
  JSON.stringify({ epoch: 1, messages: [{ role: "user", content }] });

function sse(res: http.ServerResponse, text: string) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.write(
    `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`,
  );
  res.end("data: [DONE]\n\n");
}

/** App wired to a local fake LLM; records every request the LLM receives. */
async function appWithLlm(
  env: Record<string, string> = {},
  onRequest: (
    res: http.ServerResponse,
    body: Record<string, unknown>,
  ) => void = (res) => sse(res, "ok"),
) {
  const calls: Array<Record<string, unknown>> = [];
  const llm = await listen((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      calls.push(parsed);
      onRequest(res, parsed);
    });
  });
  const config = loadConfig({
    MODEL_PROVIDER: "openai",
    OPENAI_API_KEY: "test-key",
    OPENAI_BASE_URL: `http://127.0.0.1:${llm}`,
    ...env,
  });
  const port = await listen(createApp(config, null));
  return { port, calls };
}

describe("session store path traversal", () => {
  async function setup() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "livepersona-"));
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const secret = path.join(root, "secret.json");
    fs.writeFileSync(secret, JSON.stringify({ secret: "outside-the-store" }));
    const store = new SessionStore(path.join(root, "data"));
    const config = loadConfig({ SESSION_LOGGING: "true" });
    const port = await listen(createApp(config, store));
    return { port, secret, store };
  }

  it("does not read or delete files outside the session directory", async () => {
    const { port, secret } = await setup();
    const evil = "/api/sessions/..%2F..%2Fsecret";
    const read = await raw(port, { path: evil });
    expect(read.body).not.toContain("outside-the-store");
    expect(read.status).toBe(404);

    const del = await raw(port, { method: "DELETE", path: evil });
    expect(del.status).toBe(404);
    expect(fs.existsSync(secret)).toBe(true);
  });

  it("still saves, reads and deletes real sessions", async () => {
    const { port } = await setup();
    const created = await raw(port, {
      method: "POST",
      path: "/api/sessions",
      headers: json,
      body: chat("hi"),
    });
    expect(created.status).toBe(201);
    const { session } = JSON.parse(created.body) as { session: { id: string } };
    const url = `/api/sessions/${session.id}`;
    expect((await raw(port, { path: url })).status).toBe(200);
    expect((await raw(port, { method: "DELETE", path: url })).status).toBe(200);
    expect((await raw(port, { path: url })).status).toBe(404);
  });
});

describe("LLM proxy abuse", () => {
  it("rejects DNS-rebound hosts and foreign origins on a loopback server", async () => {
    const { port, calls } = await appWithLlm();
    const rebound = await raw(port, {
      method: "POST",
      path: "/api/chat/sync",
      headers: { ...json, Host: "attacker.example" },
      body: chat("hi"),
    });
    expect(rebound.status).toBe(403);
    const crossOrigin = await raw(port, {
      method: "POST",
      path: "/api/chat/sync",
      headers: { ...json, Origin: "https://attacker.example" },
      body: chat("hi"),
    });
    expect(crossOrigin.status).toBe(403);
    expect(calls).toHaveLength(0);

    const ui = await raw(port, {
      method: "POST",
      path: "/api/chat/sync",
      headers: {
        ...json,
        Host: "localhost:5174",
        Origin: "http://localhost:5174",
      },
      body: chat("hi"),
    });
    expect(ui.status).toBe(200);
  });

  it("requires the bearer token when API_TOKEN is set", async () => {
    const { port, calls } = await appWithLlm({
      HOST: "0.0.0.0",
      API_TOKEN: "local-test-token",
    });
    const send = (auth?: string) =>
      raw(port, {
        method: "POST",
        path: "/api/chat/sync",
        headers: { ...json, ...(auth ? { Authorization: auth } : {}) },
        body: chat("hi"),
      });
    expect((await send()).status).toBe(401);
    expect((await send("Bearer wrong")).status).toBe(401);
    expect(calls).toHaveLength(0);
    expect((await send("Bearer local-test-token")).status).toBe(200);
  });

  it("refuses to expose the LLM on a public interface without a token", () => {
    const env = { MODEL_PROVIDER: "openai", OPENAI_API_KEY: "k" };
    const check = (extra: Record<string, string>) => () =>
      security.assertSafeBinding(loadConfig({ ...env, ...extra }));
    expect(check({ HOST: "0.0.0.0" })).toThrow(/API_TOKEN/);
    expect(check({ HOST: "0.0.0.0", API_TOKEN: "t" })).not.toThrow();
    expect(check({ HOST: "127.0.0.1" })).not.toThrow();
  });

  it("only forwards bounded plain-text messages", async () => {
    const { port, calls } = await appWithLlm();
    const post = (body: string, route = "/api/chat/sync") =>
      raw(port, { method: "POST", path: route, headers: json, body });

    const image = [
      { type: "image_url", image_url: { url: "http://attacker.example/x" } },
    ];
    expect((await post(chat(image))).status).toBe(400);
    expect((await post(chat(image), "/api/chat")).status).toBe(400);
    expect((await post(chat("x".repeat(500_000)))).status).toBe(400);
    expect((await post(JSON.stringify({ messages: [] }))).status).toBe(400);
    expect(calls).toHaveLength(0);

    const long = Array.from({ length: 500 }, (_, i) => ({
      role: i % 2 ? "assistant" : "user",
      content: `turn ${i}`,
    }));
    expect((await post(JSON.stringify({ messages: long }))).status).toBe(200);
    const sent = calls[0]!.messages as Array<{ content: string }>;
    expect(sent.length).toBeLessThanOrEqual(41);
    expect(sent.at(-1)!.content).toBe("turn 499");
    expect(calls[0]!.max_tokens).toBeGreaterThan(0);

    const afterLongReply = [
      { role: "assistant", content: "y".repeat(50_000) },
      { role: "user", content: "go on" },
    ];
    expect(
      (await post(JSON.stringify({ messages: afterLongReply }))).status,
    ).toBe(200);
  });

  it("stops the upstream call when a sync client disconnects", async () => {
    let upstreamClosed = false;
    let started!: () => void;
    const upstreamStarted = new Promise<void>((r) => (started = r));
    const { port } = await appWithLlm({}, (res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(": hold\n\n");
      res.on("close", () => (upstreamClosed = true));
      started();
    });
    const req = http.request({
      host: "127.0.0.1",
      port,
      method: "POST",
      path: "/api/chat/sync",
      headers: json,
    });
    req.on("error", () => undefined);
    req.end(chat("hi"));
    await upstreamStarted;
    req.destroy();
    await expect.poll(() => upstreamClosed, { timeout: 2000 }).toBe(true);
  });

  it("honors REQUEST_TIMEOUT_MS when the LLM hangs", async () => {
    const { port } = await appWithLlm({ REQUEST_TIMEOUT_MS: "200" }, () => {});
    const res = await raw(port, {
      method: "POST",
      path: "/api/chat/sync",
      headers: json,
      body: chat("hi"),
    });
    expect(res.status).toBe(502);
  }, 3000);
});

describe("error disclosure", () => {
  it("does not relay upstream error bodies", async () => {
    const { port } = await appWithLlm({}, (res) => {
      res.writeHead(401);
      res.end("Incorrect API key provided: upstream-detail");
    });
    for (const route of ["/api/chat", "/api/chat/sync"]) {
      const res = await raw(port, {
        method: "POST",
        path: route,
        headers: json,
        body: chat("hi"),
      });
      expect(res.body).toContain("LLM");
      expect(res.body).not.toContain("upstream-detail");
    }
  });

  it("does not leak stack traces for malformed JSON", async () => {
    const { port } = await appWithLlm();
    const res = await raw(port, {
      method: "POST",
      path: "/api/chat",
      headers: json,
      body: "{bad",
    });
    expect(res.status).toBe(400);
    expect(res.body).not.toMatch(/node_modules|at JSON\.parse/);
  });
});
