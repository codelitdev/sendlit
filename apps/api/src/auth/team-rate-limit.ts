import rateLimit from "express-rate-limit";

/** Limits each team to `max` requests a minute. Every call has its own count. */
export const teamRateLimit = (max: number) =>
  rateLimit({
    windowMs: 60_000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req: any) => req.teamId,
    message: { error: "too_many_requests", error_description: "Too many requests." },
  });
