import { describe, expect, it } from 'bun:test';

import { registerSpy } from '../../../../../test/test-utils';
import { createMeterContext, isCheckerRegistered } from '../../checker-registry';
import checkerDef from '../opencode-go-checker';

const makeCtx = (opts: Record<string, unknown> = {}) =>
  createMeterContext('opencode-go-test', 'opencode-go', {
    apiKey: 'oc_sk_test',
    ...opts,
  });

function mockUsageJson(usage: unknown): string {
  return JSON.stringify({ usage });
}

const FULL_USAGE = {
  rolling: { status: 'ok', percent: 0, resetsAt: '2026-12-03T12:41:11.422Z' },
  weekly: { status: 'ok', percent: 10, resetsAt: '2026-12-07T00:00:00.000Z' },
  monthly: { status: 'ok', percent: 5, resetsAt: '2026-12-29T22:36:35.000Z' },
};

describe('opencode-go checker', () => {
  const setFetchMock = (impl: (...args: unknown[]) => Promise<Response>): void => {
    registerSpy(global, 'fetch').mockImplementation(impl);
  };

  it('is registered under opencode-go', () => {
    expect(isCheckerRegistered('opencode-go')).toBe(true);
  });

  it('returns rolling_5h, weekly, and monthly allowance meters', async () => {
    setFetchMock(async () => new Response(mockUsageJson(FULL_USAGE), { status: 200 }));

    const meters = await checkerDef.check(makeCtx());
    expect(meters).toHaveLength(3);

    const rolling = meters.find((m) => m.key === 'rolling_5h')!;
    expect(rolling.kind).toBe('allowance');
    expect(rolling.unit).toBe('percentage');
    expect(rolling.used).toBe(0);
    expect(rolling.remaining).toBe(100);
    expect(rolling.periodValue).toBe(5);
    expect(rolling.periodUnit).toBe('hour');
    expect(rolling.periodCycle).toBe('rolling');
    expect(rolling.resetsAt).toBe('2026-12-03T12:41:11.422Z');

    const weekly = meters.find((m) => m.key === 'weekly')!;
    expect(weekly.used).toBe(10);
    expect(weekly.remaining).toBe(90);
    expect(weekly.periodValue).toBe(7);
    expect(weekly.periodUnit).toBe('day');
    expect(weekly.resetsAt).toBe('2026-12-07T00:00:00.000Z');

    const monthly = meters.find((m) => m.key === 'monthly')!;
    expect(monthly.used).toBe(5);
    expect(monthly.remaining).toBe(95);
    expect(monthly.periodValue).toBe(1);
    expect(monthly.periodUnit).toBe('month');
    expect(monthly.resetsAt).toBe('2026-12-29T22:36:35.000Z');
  });

  it('sends the API key as Bearer token to the zen usage endpoint', async () => {
    let capturedUrl: string | undefined;
    let capturedAuth: string | undefined;

    setFetchMock(async (input: unknown, init: unknown) => {
      capturedUrl = typeof input === 'string' ? input : String(input);
      const headers = new Headers((init as RequestInit | undefined)?.headers);
      capturedAuth = headers.get('Authorization') ?? undefined;
      return new Response(mockUsageJson(FULL_USAGE), { status: 200 });
    });

    await checkerDef.check(makeCtx());
    expect(capturedUrl).toBe('https://opencode.ai/zen/go/v1/usage');
    expect(capturedAuth).toBe('Bearer oc_sk_test');
  });

  it('uses custom endpoint when configured', async () => {
    let capturedUrl: string | undefined;

    setFetchMock(async (input: unknown) => {
      capturedUrl = typeof input === 'string' ? input : String(input);
      return new Response(mockUsageJson(FULL_USAGE), { status: 200 });
    });

    await checkerDef.check(makeCtx({ endpoint: 'https://custom.example.com/usage' }));
    expect(capturedUrl).toBe('https://custom.example.com/usage');
  });

  it('maps status rate-limited to used = 100', async () => {
    setFetchMock(
      async () =>
        new Response(
          mockUsageJson({
            rolling: { status: 'rate-limited', percent: 87, resetsAt: '2026-12-03T18:00:00.000Z' },
          }),
          { status: 200 }
        )
    );

    const meters = await checkerDef.check(makeCtx());
    expect(meters).toHaveLength(1);
    expect(meters[0]!.key).toBe('rolling_5h');
    expect(meters[0]!.used).toBe(100);
    expect(meters[0]!.remaining).toBe(0);
    expect(meters[0]!.resetsAt).toBe('2026-12-03T18:00:00.000Z');
  });

  it('returns partial meters when only some windows are present', async () => {
    setFetchMock(
      async () =>
        new Response(mockUsageJson({ monthly: { status: 'ok', percent: 80 } }), { status: 200 })
    );

    const meters = await checkerDef.check(makeCtx());
    expect(meters).toHaveLength(1);
    expect(meters[0]!.key).toBe('monthly');
    expect(meters[0]!.used).toBe(80);
    expect(meters[0]!.resetsAt).toBeUndefined();
  });

  it('throws when no usage windows are present', async () => {
    setFetchMock(async () => new Response(JSON.stringify({ usage: {} }), { status: 200 }));

    await expect(checkerDef.check(makeCtx())).rejects.toThrow(
      'Could not parse any OpenCode Go usage windows'
    );
  });

  it('throws a clear error on 401 (invalid/expired API key)', async () => {
    setFetchMock(
      async () => new Response('Unauthorized', { status: 401, statusText: 'Unauthorized' })
    );

    await expect(checkerDef.check(makeCtx())).rejects.toThrow(
      'OpenCode Go API key is invalid or expired (HTTP 401)'
    );
  });

  it('throws a clear error on 403 (no active Go subscription)', async () => {
    setFetchMock(async () => new Response('Forbidden', { status: 403, statusText: 'Forbidden' }));

    await expect(checkerDef.check(makeCtx())).rejects.toThrow(
      'no active Go subscription for this API key (HTTP 403)'
    );
  });

  it('throws on other non-200 responses', async () => {
    setFetchMock(
      async () => new Response('Server Error', { status: 500, statusText: 'Internal Server Error' })
    );

    await expect(checkerDef.check(makeCtx())).rejects.toThrow('OpenCode Go usage error 500');
  });

  it('throws when apiKey is missing', async () => {
    await expect(checkerDef.check(createMeterContext('test', 'opencode-go', {}))).rejects.toThrow(
      "Required option 'apiKey'"
    );
  });
});
