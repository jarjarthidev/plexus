import { z } from 'zod';

import { logger } from '../../../utils/logger';
import { defineChecker } from '../checker-registry';

const CONSOLE_BASE_URL = 'https://opencode.ai';
const GO_STATUS_PATH = '/console/api/go/status';
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Gecko/20100101 Firefox/148.0';
const FETCH_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 5;

interface OpenCodeGoWindow {
  usagePercent: number;
  resetsAt?: string;
}

interface ConsoleUsageWindow {
  percent?: unknown;
  usagePercent?: unknown;
  resetsAt?: unknown;
  resetAt?: unknown;
}

function toFiniteNumber(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(value) : (value as number);
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

function toIsoString(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

function parseUsageWindow(raw: ConsoleUsageWindow | undefined): OpenCodeGoWindow | null {
  if (!raw || typeof raw !== 'object') return null;
  const usagePercent = toFiniteNumber(raw.percent) ?? toFiniteNumber(raw.usagePercent);
  if (usagePercent === null) return null;
  const resetsAt = toIsoString(raw.resetsAt) ?? toIsoString(raw.resetAt);
  return resetsAt ? { usagePercent, resetsAt } : { usagePercent };
}

interface ConsoleMeter {
  usedMicroCents?: unknown;
  limitMicroCents?: unknown;
  resetsAt?: unknown;
  resetAt?: unknown;
}

function parseMeter(
  meter: ConsoleMeter | undefined,
  fallbackResetsAt?: string
): OpenCodeGoWindow | null {
  if (!meter || typeof meter !== 'object') return null;
  const used = toFiniteNumber(meter.usedMicroCents);
  const limit = toFiniteNumber(meter.limitMicroCents);
  if (used === null || limit === null || limit <= 0) return null;
  const resetsAt = toIsoString(meter.resetsAt) ?? toIsoString(meter.resetAt) ?? fallbackResetsAt;
  const usagePercent = (100 * used) / limit;
  return resetsAt ? { usagePercent, resetsAt } : { usagePercent };
}

// The console SPA serves Go usage as JSON at /console/api/go/status. Two shapes
// are known: { usage: { rolling|weekly|monthly: { percent, resetsAt } } } and
// { access: { meters: { fiveHour|week|month }, endsAt } } with micro-cent meters.
function parseConsolePayload(payload: unknown): {
  rolling: OpenCodeGoWindow | null;
  weekly: OpenCodeGoWindow | null;
  monthly: OpenCodeGoWindow | null;
} {
  const empty = { rolling: null, weekly: null, monthly: null };
  if (!payload || typeof payload !== 'object') return empty;
  const root = payload as Record<string, unknown>;

  const usage = (root.usage ?? null) as Record<string, ConsoleUsageWindow> | null;
  if (usage && typeof usage === 'object') {
    const parsed = {
      rolling: parseUsageWindow(usage.rolling),
      weekly: parseUsageWindow(usage.weekly),
      monthly: parseUsageWindow(usage.monthly),
    };
    if (parsed.rolling || parsed.weekly || parsed.monthly) return parsed;
  }

  const access = (root.access ?? null) as {
    meters?: Record<string, ConsoleMeter>;
    endsAt?: unknown;
  } | null;
  if (access && typeof access === 'object' && access.meters && typeof access.meters === 'object') {
    const monthFallback = toIsoString(access.endsAt);
    return {
      rolling: parseMeter(access.meters.fiveHour),
      weekly: parseMeter(access.meters.week),
      monthly: parseMeter(access.meters.month, monthFallback),
    };
  }

  return empty;
}

export default defineChecker({
  type: 'opencode-go',
  displayName: 'OpenCode Go',
  meterOrder: ['rolling_5h', 'weekly', 'monthly'],
  optionsSchema: z.object({
    workspaceId: z.string().min(1, 'OpenCode Go workspace ID is required'),
    authCookie: z.string().min(1, 'OpenCode Go auth cookie is required'),
    endpoint: z.string().url().optional(),
  }),
  async check(ctx) {
    const workspaceId = ctx.getOption<string>('workspaceId', '').trim();
    const authCookie = ctx.getOption<string>('authCookie', '').trim();
    if (!workspaceId || !authCookie) {
      const missing = [!workspaceId && 'workspaceId', !authCookie && 'authCookie']
        .filter(Boolean)
        .join(', ');
      throw new Error(
        `OpenCode Go requires ${missing} in quota_checker.options. ` +
          'Set these in the provider config (e.g. options: { workspaceId: "...", authCookie: "..." })'
      );
    }
    const configuredEndpoint = ctx.getOption<string>('endpoint', '');
    const endpoint = configuredEndpoint || `${CONSOLE_BASE_URL}${GO_STATUS_PATH}`;

    logger.silly(`Fetching OpenCode Go console API: ${endpoint}`);

    let response: Response;
    let url = endpoint;
    for (let redirects = 0; ; redirects++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      try {
        response = await fetch(url, {
          method: 'GET',
          redirect: 'manual',
          headers: {
            'User-Agent': USER_AGENT,
            Accept: 'application/json',
            Cookie: `auth=${authCookie}`,
            'x-org-id': workspaceId,
          },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }

      if (response.status === 401 || response.status === 403) {
        throw new Error(
          `OpenCode Go console API returned ${response.status}: auth cookie expired or invalid — ` +
            'sign in again at https://opencode.ai/console, copy the fresh session cookie, ' +
            'and update quota_checker.options.authCookie'
        );
      }

      if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
        if (redirects >= MAX_REDIRECTS) {
          throw new Error(`OpenCode Go console API: too many redirects (>${MAX_REDIRECTS})`);
        }
        url = new URL(response.headers.get('location')!, url).toString();
        logger.silly(`Following OpenCode Go redirect to: ${url}`);
        continue;
      }

      break;
    }

    if (!response.ok) {
      throw new Error(`OpenCode Go console API error ${response.status}: ${response.statusText}`);
    }

    const payload: unknown = await response.json();
    const { rolling, weekly, monthly } = parseConsolePayload(payload);

    if (!rolling && !weekly && !monthly) {
      throw new Error(
        'Could not parse any OpenCode Go console usage windows ' +
          '(usage.rolling/weekly/monthly or access.meters.fiveHour/week/month)'
      );
    }

    const meters = [];

    if (rolling) {
      meters.push(
        ctx.allowance({
          key: 'rolling_5h',
          label: 'Rolling 5h quota',
          unit: 'percentage',
          used: rolling.usagePercent,
          remaining: Math.max(0, 100 - rolling.usagePercent),
          periodValue: 5,
          periodUnit: 'hour',
          periodCycle: 'rolling',
          ...(rolling.resetsAt ? { resetsAt: rolling.resetsAt } : {}),
        })
      );
    }

    if (weekly) {
      meters.push(
        ctx.allowance({
          key: 'weekly',
          label: 'Weekly',
          unit: 'percentage',
          used: weekly.usagePercent,
          remaining: Math.max(0, 100 - weekly.usagePercent),
          periodValue: 7,
          periodUnit: 'day',
          periodCycle: 'rolling',
          ...(weekly.resetsAt ? { resetsAt: weekly.resetsAt } : {}),
        })
      );
    }

    if (monthly) {
      meters.push(
        ctx.allowance({
          key: 'monthly',
          label: 'Monthly quota',
          unit: 'percentage',
          used: monthly.usagePercent,
          remaining: Math.max(0, 100 - monthly.usagePercent),
          periodValue: 1,
          periodUnit: 'month',
          periodCycle: 'rolling',
          ...(monthly.resetsAt ? { resetsAt: monthly.resetsAt } : {}),
        })
      );
    }

    logger.debug(`Returning ${meters.length} OpenCode Go meter(s)`);
    return meters;
  },
});
