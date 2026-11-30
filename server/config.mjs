import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvFile } from "node:process";

const serverDirectory = path.dirname(fileURLToPath(import.meta.url));
export const projectRoot = path.resolve(serverDirectory, "..");
export const contentRoot = path.join(projectRoot, "content");
export const publicRoot = path.join(projectRoot, "public");
export const adminRoot = path.join(projectRoot, "admin");

// Explicit environment variables (for example from systemd) take precedence.
try {
  loadEnvFile(path.join(projectRoot, ".env"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

export function readConfig(env = process.env) {
  const config = {
    port: Number(env.GIVEAWAY_PORT || 4175),
    host: env.GIVEAWAY_HOST || "0.0.0.0",
    seasonYear: Number(env.GIVEAWAY_SEASON_YEAR || 2026),
    timezone: env.GIVEAWAY_TIMEZONE || "Europe/Moscow",
    dbPath: env.GIVEAWAY_DB_PATH || path.join(projectRoot, "data", "giveaway.sqlite"),
    sessionSecret: env.GIVEAWAY_SESSION_SECRET || "local-development-session-secret",
    recipientPassword: env.GIVEAWAY_RECIPIENT_PASSWORD || "recipient-dev",
    adminPassword: env.GIVEAWAY_ADMIN_PASSWORD || "admin-dev",
    isProduction: env.NODE_ENV === "production",
  };
  if (!Number.isInteger(config.seasonYear) || config.seasonYear < 2020 || config.seasonYear > 2100) {
    throw new Error("GIVEAWAY_SEASON_YEAR must be a valid year");
  }
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    throw new Error("GIVEAWAY_PORT must be a valid port");
  }
  if (config.isProduction) {
    for (const [key, value, fallback] of [
      ["GIVEAWAY_SESSION_SECRET", config.sessionSecret, "local-development-session-secret"],
      ["GIVEAWAY_RECIPIENT_PASSWORD", config.recipientPassword, "recipient-dev"],
      ["GIVEAWAY_ADMIN_PASSWORD", config.adminPassword, "admin-dev"],
    ]) {
      if (value === fallback || value.startsWith("replace-with-")) throw new Error(`${key} must be configured in production`);
    }
  }
  return Object.freeze(config);
}

export function localDateToUtc(year, month, day, hour, minute, timezone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const parts = zonedParts(new Date(guess), timezone);
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second, 0);
  return new Date(guess + (guess - asUtc));
}

export function zonedParts(date, timezone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, Number(part.value)]));
  return values;
}

export function seasonDates(config) {
  const slots = Array.from({ length: 31 }, (_, index) => {
    const day = index + 1;
    const openAt = localDateToUtc(config.seasonYear, 12, day, 0, 0, config.timezone);
    return { day, date: `${config.seasonYear}-12-${String(day).padStart(2, "0")}`, openAt };
  });
  return {
    slots,
  };
}
