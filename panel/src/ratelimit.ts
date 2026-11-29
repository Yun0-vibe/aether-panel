import type { FastifyReply, FastifyRequest } from "fastify";

/**
 * Dependency-free fixed-window rate limiter for the auth-sensitive endpoints.
 * Buckets are keyed per (route, client IP) and pruned opportunistically.
 */

const buckets = new Map<string, number[]>();

export interface RateLimitOptions {
  /** Route name — part of the bucket key. */
  name: string;
  /** Requests allowed per window. */
  max: number;
  /** Window length in milliseconds. */
  windowMs: number;
}

export function rateLimit(opts: RateLimitOptions) {
  return async function run(req: FastifyRequest, reply: FastifyReply): Promise<void> {
    const now = Date.now();
    const key = `${opts.name}:${req.ip ?? "unknown"}`;
    const hits = (buckets.get(key) ?? []).filter((t) => now - t < opts.windowMs);
    if (hits.length >= opts.max) {
      const retryAfter = Math.max(1, Math.ceil((hits[0] + opts.windowMs - now) / 1000));
      reply.header("Retry-After", retryAfter);
      reply.status(429).send({
        error: `Too many attempts — try again in ${retryAfter}s`,
        retryAfterSec: retryAfter,
      });
      return;
    }
    hits.push(now);
    buckets.set(key, hits);
    if (buckets.size > 5000) prune(now);
  };
}

function prune(now: number) {
  for (const [key, hits] of buckets) {
    if (hits.every((t) => now - t > 15 * 60_000)) buckets.delete(key);
  }
}

// Drop stale buckets periodically so idle instances stay tidy.
const sweeper = setInterval(() => prune(Date.now()), 10 * 60_000);
sweeper.unref?.();
