import { describe, expect, it } from 'bun:test';

import { registerSpy } from '../../../../../test/test-utils';
import { createMeterContext, isCheckerRegistered } from '../../checker-registry';
import checkerDef from '../opencode-go-checker';

const makeCtx = (opts: Record<string, unknown> = {}) =>
  createMeterContext('opencode-go-test', 'opencode-go', {
    workspaceId: 'ws-test',
    authCookie: 'test-cookie',
    ...opts,
  });

function mockUsagePayload(windows: {
  rolling?: { percent: number; resetsAt?: string };
  weekly?: { percent: number; resetsAt?: string };
  monthly?: { percent: number; resetsAt?: string };
}): string {
  return JSON.stringify({
    status: 'ok',
    usage: {
      rolling: windows.rolling ? { status: 'ok', ...windows.rolling } : undefined,
      weekly: windows.weekly ? { status: 'ok', ...windows.weekly } : undefined,
      monthly: windows.monthly ? { status: 'ok', ...windows.monthly } : undefined,
    },
  });
}

function mockMetersPayload(meters: {
  fiveHour?: { usedMicroCents: number; limitMicroCents: number; resetsAt?: string };
  week?: { usedMicroCents: number; limitMicroCents: number; resetsAt?: string };
  month?: { usedMicroCents: number; limitMicroCents: number };
  endsAt?: string;
}): string {
  return JSON.stringify({
    access: {
      endsAt: meters.endsAt,
      meters: {
        fiveHour: meters.fiveHour,
        week: meters.week,
        month: meters.month,
      },
    },
  });
}

describe('opencode-go checker', () => {
  const setFetchMock = (impl: (...args: unknown[]) => Promise<Response>): void => {
    registerSpy(global, 'fetch').mockImplementation(impl);
  };

  it('is registered under opencode-go', () => {
    expect(isCheckerRegistered('opencode-go')).toBe(true);
  });

  it('returns rolling_5h, weekly, and monthly allowance meters from the console usage shape', async () => {
    setFetchMock(
      async () =>
        new Response(
          mockUsagePayload({
            rolling: { percent: 12.5, resetsAt: '2026-12-01T18:00:00.000Z' },
            weekly: { percent: 30, resetsAt: '2026-12-08T00:00:00.000Z' },
            monthly: { percent: 50, resetsAt: '2027-01-01T00:00:00.000Z' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
    );

    const meters = await checkerDef.check(makeCtx());
    expect(meters).toHaveLength(3);

    const rolling = meters.find((m) => m.key === 'rolling_5h')!;
    expect(rolling.kind).toBe('allowance');
    expect(rolling.unit).toBe('percentage');
    expect(rolling.used).toBe(12.5);
    expect(rolling.remaining).toBe(87.5);
    expect(rolling.periodValue).toBe(5);
    expect(rolling.periodUnit).toBe('hour');
    expect(rolling.periodCycle).toBe('rolling');
    expect(rolling.resetsAt).toBe('2026-12-01T18:00:00.000Z');

    const weekly = meters.find((m) => m.key === 'weekly')!;
    expect(weekly.used).toBe(30);
    expect(weekly.remaining).toBe(70);
    expect(weekly.periodValue).toBe(7);
    expect(weekly.periodUnit).toBe('day');
    expect(weekly.resetsAt).toBe('2026-12-08T00:00:00.000Z');

    const monthly = meters.find((m) => m.key === 'monthly')!;
    expect(monthly.used).toBe(50);
    expect(monthly.remaining).toBe(50);
    expect(monthly.periodValue).toBe(1);
    expect(monthly.periodUnit).toBe('month');
    expect(monthly.resetsAt).toBe('2027-01-01T00:00:00.000Z');
  });

  it('returns partial meters when only some windows are available', async () => {
    setFetchMock(
      async () =>
        new Response(
          mockUsagePayload({ monthly: { percent: 80, resetsAt: '2027-01-01T00:00:00Z' } }),
          {
            status: 200,
          }
        )
    );

    const meters = await checkerDef.check(makeCtx());
    expect(meters).toHaveLength(1);
    expect(meters[0]!.key).toBe('monthly');
    expect(meters[0]!.used).toBe(80);
  });

  it('parses the access.meters micro-cents shape with endsAt as the month reset fallback', async () => {
    setFetchMock(
      async () =>
        new Response(
          mockMetersPayload({
            fiveHour: {
              usedMicroCents: 2_500_000,
              limitMicroCents: 10_000_000,
              resetsAt: '2026-12-01T18:00:00Z',
            },
            week: {
              usedMicroCents: 9_000_000,
              limitMicroCents: 30_000_000,
              resetsAt: '2026-12-08T00:00:00Z',
            },
            month: { usedMicroCents: 15_000_000, limitMicroCents: 60_000_000 },
            endsAt: '2027-01-01T00:00:00Z',
          }),
          { status: 200 }
        )
    );

    const meters = await checkerDef.check(makeCtx());
    expect(meters).toHaveLength(3);
    expect(meters.find((m) => m.key === 'rolling_5h')?.used).toBe(25);
    expect(meters.find((m) => m.key === 'rolling_5h')?.resetsAt).toBe('2026-12-01T18:00:00.000Z');
    expect(meters.find((m) => m.key === 'weekly')?.used).toBe(30);
    expect(meters.find((m) => m.key === 'monthly')?.used).toBe(25);
    expect(meters.find((m) => m.key === 'monthly')?.resetsAt).toBe('2027-01-01T00:00:00.000Z');
  });

  it('sends auth cookie, x-org-id header, and user-agent to the console API', async () => {
    let capturedCookie: string | undefined;
    let capturedOrgId: string | undefined;
    let capturedUA: string | undefined;
    let capturedUrl: string | undefined;

    setFetchMock(async (input: unknown, init: unknown) => {
      capturedUrl = typeof input === 'string' ? input : undefined;
      const headers = new Headers((init as RequestInit | undefined)?.headers);
      capturedCookie = headers.get('Cookie') ?? undefined;
      capturedOrgId = headers.get('x-org-id') ?? undefined;
      capturedUA = headers.get('User-Agent') ?? undefined;
      return new Response(
        mockUsagePayload({ rolling: { percent: 5, resetsAt: '2026-12-01T18:00:00Z' } }),
        {
          status: 200,
        }
      );
    });

    await checkerDef.check(makeCtx());
    expect(capturedUrl).toBe('https://opencode.ai/console/api/go/status');
    expect(capturedCookie).toBe('auth=test-cookie');
    expect(capturedOrgId).toBe('ws-test');
    expect(capturedUA).toContain('Firefox');
  });

  it('follows a 302 redirect to the console page and retries', async () => {
    const requestedUrls: string[] = [];
    setFetchMock(async (input: unknown) => {
      const url = typeof input === 'string' ? input : String(input);
      requestedUrls.push(url);
      if (requestedUrls.length === 1) {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://opencode.ai/console/ws-test/go' },
        });
      }
      return new Response(
        mockUsagePayload({ rolling: { percent: 7, resetsAt: '2026-12-01T18:00:00Z' } }),
        { status: 200 }
      );
    });

    const meters = await checkerDef.check(makeCtx());
    expect(requestedUrls).toHaveLength(2);
    expect(requestedUrls[1]).toBe('https://opencode.ai/console/ws-test/go');
    expect(meters.find((m) => m.key === 'rolling_5h')?.used).toBe(7);
  });

  it('throws a clear error on 401 (expired cookie)', async () => {
    setFetchMock(
      async () => new Response('Unauthorized', { status: 401, statusText: 'Unauthorized' })
    );

    await expect(checkerDef.check(makeCtx())).rejects.toThrow('auth cookie expired or invalid');
  });

  it('throws a clear error on 403 (no access to the workspace)', async () => {
    setFetchMock(async () => new Response('Forbidden', { status: 403, statusText: 'Forbidden' }));

    await expect(checkerDef.check(makeCtx())).rejects.toThrow('auth cookie expired or invalid');
  });

  it('throws on too many redirects', async () => {
    setFetchMock(
      async () =>
        new Response(null, {
          status: 302,
          headers: { Location: 'https://opencode.ai/console/ws-test/go' },
        })
    );

    await expect(checkerDef.check(makeCtx())).rejects.toThrow('too many redirects');
  });

  it('throws on other non-200 responses', async () => {
    setFetchMock(
      async () => new Response('Server Error', { status: 500, statusText: 'Internal Server Error' })
    );

    await expect(checkerDef.check(makeCtx())).rejects.toThrow('OpenCode Go console API error 500');
  });

  it('throws when no windows can be parsed from the JSON payload', async () => {
    setFetchMock(
      async () => new Response(JSON.stringify({ status: 'ok', usage: {} }), { status: 200 })
    );

    await expect(checkerDef.check(makeCtx())).rejects.toThrow(
      'Could not parse any OpenCode Go console usage windows'
    );
  });

  it('uses custom endpoint when configured', async () => {
    let capturedUrl: string | undefined;

    setFetchMock(async (input: unknown) => {
      capturedUrl = typeof input === 'string' ? input : undefined;
      return new Response(
        mockUsagePayload({ rolling: { percent: 1, resetsAt: '2026-12-01T18:00:00Z' } }),
        { status: 200 }
      );
    });

    await checkerDef.check(makeCtx({ endpoint: 'https://custom.example.com/go/status' }));
    expect(capturedUrl).toBe('https://custom.example.com/go/status');
  });

  it('throws with actionable message when workspaceId is missing', async () => {
    await expect(checkerDef.check(createMeterContext('test', 'opencode-go', {}))).rejects.toThrow(
      'OpenCode Go requires workspaceId, authCookie'
    );
  });

  it('throws with actionable message when authCookie is missing', async () => {
    await expect(
      checkerDef.check(createMeterContext('test', 'opencode-go', { workspaceId: 'ws-1' }))
    ).rejects.toThrow('OpenCode Go requires authCookie');
  });
});
