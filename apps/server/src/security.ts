import { createHash, timingSafeEqual } from "node:crypto";
import type { ErrorRequestHandler, RequestHandler } from "express";
import { llmConfigured, type AppConfig } from "./config.js";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function isLoopback(host: string): boolean {
  return LOOPBACK.has(host.toLowerCase());
}

/**
 * Refuse to start when a paid LLM or stored conversations would be reachable
 * from the network without authentication.
 */
export function assertSafeBinding(config: AppConfig): void {
  if (isLoopback(config.host) || config.apiToken) return;
  if (llmConfigured(config) || config.sessionLogging) {
    throw new Error(
      `HOST=${config.host} exposes the LLM or saved sessions to the network. ` +
        "Set API_TOKEN, or bind to 127.0.0.1.",
    );
  }
}

function hostnameOf(hostHeader: string | undefined): string {
  try {
    return new URL(`http://${hostHeader}`).hostname;
  } catch {
    return "";
  }
}

function sameToken(a: string, b: string): boolean {
  const digest = (v: string) => createHash("sha256").update(v).digest();
  return timingSafeEqual(digest(a), digest(b));
}

/**
 * Access control for the API:
 * - with API_TOKEN set, every request needs `Authorization: Bearer <token>`
 * - otherwise a loopback server only answers loopback Host headers, which stops
 *   DNS rebinding from other websites
 * - writes carrying a foreign Origin are refused; CORS alone does not stop the
 *   request from running, only the page from reading the answer
 */
export function guard(config: AppConfig): RequestHandler {
  return (req, res, next) => {
    if (config.apiToken) {
      const [scheme, token] = (req.headers.authorization ?? "").split(" ");
      if (scheme !== "Bearer" || !sameToken(token ?? "", config.apiToken)) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }
    } else if (
      isLoopback(config.host) &&
      !isLoopback(hostnameOf(req.headers.host))
    ) {
      res.status(403).json({ error: "Host not allowed" });
      return;
    }

    const origin = req.headers.origin;
    const isWrite = !["GET", "HEAD", "OPTIONS"].includes(req.method);
    if (
      isWrite &&
      origin &&
      config.corsOrigin !== "*" &&
      origin !== config.corsOrigin &&
      origin !== `http://${req.headers.host}` &&
      origin !== `https://${req.headers.host}`
    ) {
      res.status(403).json({ error: "Origin not allowed" });
      return;
    }
    next();
  };
}

/** JSON errors without stack traces or file paths. */
export const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const status = Number((err as { status?: unknown }).status);
  if (status >= 400 && status < 500) {
    res.status(status).json({ error: "Invalid request body" });
    return;
  }
  console.error(err);
  res.status(500).json({ error: "Internal server error" });
};
