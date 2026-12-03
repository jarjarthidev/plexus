import { z } from 'zod';

import { logger } from '../../../utils/logger';
import { defineChecker } from '../checker-registry';

const USAGE_ENDPOINT = 'https://opencode.ai/zen/go/v1/usage';
const USAGE_TIMEOUT_MS = 10_000;

interface UsageWindow {
  status?: string;
  percent?: number;
  resetsAt?: string;
}

interface UsageResponse {
  usage?: {
    rolling?: UsageWindow;
    weekly?: UsageWindow;
    monthly?: UsageWindow;
  };
}

// rate-limited means the window is exhausted until resetsAt.
function windowUsed(window: UsageWindow): number {
  if (window.status === 'rate-limited') return 100;
  const percent = Number(window.percent);
  if (!Number.isFinite(percent)) {
    throw new Error(`OpenCode Go usage window has invalid percent: ${String(window.percent)}`);
  }
  return percent;
}

export default defineChecker({
  type: 'opencode-go',
  displayName: 'OpenCode Go',
  meterOrder: ['rolling_5h', 'weekly', 'monthly'],
  optionsSchema: z.object({
    apiKey: z.string().min(1, 'OpenCode Go API key is required'),
    endpoint: z.string().url().optional(),
  }),
  async check(ctx) {
    // Injected from the provider's api_key by config-service when not set explicitly.
    const apiKey = ctx.requireOption<string>('apiKey').trim();
    const endpoint = ctx.getOption<string>('endpoint', USAGE_ENDPOINT);

    logger.silly(`Fetching OpenCode Go usage: ${endpoint}`);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), USAGE_TIMEOUT_MS);

    let data: UsageResponse;
    try {
      const response = await fetch(endpoint, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });

      if (response.status === 401) {
        throw new Error('OpenCode Go API key is invalid or expired (HTTP 401)');
      }
      if (response.status === 403) {
        throw new Error('OpenCode Go: no active Go subscription for this API key (HTTP 403)');
      }
      if (!response.ok) {
        throw new Error(`OpenCode Go usage error ${response.status}: ${response.statusText}`);
      }

      data = (await response.json()) as UsageResponse;
    } finally {
      clearTimeout(timeout);
    }

    const windows = data.usage;
    if (!windows || (!windows.rolling && !windows.weekly && !windows.monthly)) {
      throw new Error('Could not parse any OpenCode Go usage windows from /zen/go/v1/usage');
    }

    const meters = [];

    if (windows.rolling) {
      const used = windowUsed(windows.rolling);
      meters.push(
        ctx.allowance({
          key: 'rolling_5h',
          label: 'Rolling 5h quota',
          unit: 'percentage',
          used,
          remaining: Math.max(0, 100 - used),
          periodValue: 5,
          periodUnit: 'hour',
          periodCycle: 'rolling',
          ...(windows.rolling.resetsAt ? { resetsAt: windows.rolling.resetsAt } : {}),
        })
      );
    }

    if (windows.weekly) {
      const used = windowUsed(windows.weekly);
      meters.push(
        ctx.allowance({
          key: 'weekly',
          label: 'Weekly',
          unit: 'percentage',
          used,
          remaining: Math.max(0, 100 - used),
          periodValue: 7,
          periodUnit: 'day',
          periodCycle: 'rolling',
          ...(windows.weekly.resetsAt ? { resetsAt: windows.weekly.resetsAt } : {}),
        })
      );
    }

    if (windows.monthly) {
      const used = windowUsed(windows.monthly);
      meters.push(
        ctx.allowance({
          key: 'monthly',
          label: 'Monthly quota',
          unit: 'percentage',
          used,
          remaining: Math.max(0, 100 - used),
          periodValue: 1,
          periodUnit: 'month',
          periodCycle: 'rolling',
          ...(windows.monthly.resetsAt ? { resetsAt: windows.monthly.resetsAt } : {}),
        })
      );
    }

    logger.debug(`Returning ${meters.length} OpenCode Go meter(s)`);
    return meters;
  },
});
