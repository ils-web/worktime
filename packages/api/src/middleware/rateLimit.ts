import { Request, Response, NextFunction } from 'express';

interface RateLimitRecord {
  count: number;
  resetAt: number;
}

/**
 * Scoped in-memory rate limiting middleware with automatic pruning.
 * Each middleware instance keeps its own isolated Map so endpoints never collide,
 * and expired records are purged to prevent unbounded memory growth on warm serverless instances.
 */
export function rateLimiter(options: { windowMs?: number; max?: number; maxEntries?: number } = {}) {
  const windowMs = options.windowMs ?? 60 * 1000; // 1 minute
  const max = options.max ?? 15; // 15 requests
  const maxEntries = options.maxEntries ?? 5000;
  const rateLimitMap = new Map<string, RateLimitRecord>();

  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();

    if (rateLimitMap.size > 500) {
      for (const [key, rec] of rateLimitMap) {
        if (now > rec.resetAt) {
          rateLimitMap.delete(key);
        }
      }
      if (rateLimitMap.size >= maxEntries) {
        rateLimitMap.clear();
      }
    }

    const record = rateLimitMap.get(ip);
    if (!record || now > record.resetAt) {
      rateLimitMap.set(ip, { count: 1, resetAt: now + windowMs });
      return next();
    }

    if (record.count >= max) {
      res.status(429).json({
        error: 'Too many requests. Please try again later.',
        errorCode: 'RATE_LIMIT_EXCEEDED',
      });
      return;
    }

    record.count++;
    next();
  };
}
