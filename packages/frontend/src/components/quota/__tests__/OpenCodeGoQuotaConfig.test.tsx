import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test';

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { useHappyDom } from '../../../../test/happydom';
import { OpenCodeGoQuotaConfig } from '../OpenCodeGoQuotaConfig';

useHappyDom();

// React 19 refuses to flush act() updates without this flag in a non-RTL setup.
const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;

afterAll(() => {
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
});

describe('OpenCodeGoQuotaConfig', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  async function mount(options: Record<string, unknown>) {
    await act(async () => {
      root.render(<OpenCodeGoQuotaConfig options={options} onChange={() => {}} />);
    });
  }

  async function mountWithSpy(options: Record<string, unknown>) {
    const calls: Record<string, unknown>[] = [];
    await act(async () => {
      root.render(
        <OpenCodeGoQuotaConfig options={options} onChange={(next) => calls.push(next)} />
      );
    });
    return calls;
  }

  async function type(input: HTMLInputElement, value: string) {
    // React tracks the DOM value through its own setter, and happy-dom only
    // delivers onChange for a change that looks like a keystroke: go through
    // the prototype setter and replay the keyboard events around it.
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      input.dispatchEvent(new Event('focusin', { bubbles: true }));
      input.dispatchEvent(new Event('keydown', { bubbles: true }));
      setter?.call(input, value);
      input.dispatchEvent(new Event('keyup', { bubbles: true }));
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  it('offers an optional API key and endpoint instead of the removed workspace credentials', async () => {
    await mount({});

    const apiKey = container.querySelector<HTMLInputElement>('input#opencode-go-api-key');
    expect(apiKey).not.toBeNull();
    expect(apiKey?.type).toBe('password');
    expect(container.querySelector('input#opencode-go-endpoint')).not.toBeNull();

    // The zen usage API authenticates with a Bearer key: no workspace id, no cookie.
    expect(container.querySelector('input#opencode-go-workspace-id')).toBeNull();
    expect(container.querySelector('input#opencode-go-auth-cookie')).toBeNull();
    expect(container.querySelectorAll('.text-danger').length).toBe(0);
  });

  it('shows the stored API key', async () => {
    await mount({ apiKey: 'oc_sk_test' });
    const apiKey = container.querySelector<HTMLInputElement>('input#opencode-go-api-key');
    expect(apiKey?.value).toBe('oc_sk_test');
  });

  it('drops the option when the field is cleared, so the provider key is injected', async () => {
    const calls = await mountWithSpy({ apiKey: 'oc_sk_old' });
    const apiKey = container.querySelector<HTMLInputElement>('input#opencode-go-api-key');
    await type(apiKey!, '');

    expect(calls.at(-1)).toEqual({});
  });

  it('keeps a typed value as-is', async () => {
    const calls = await mountWithSpy({});
    const endpoint = container.querySelector<HTMLInputElement>('input#opencode-go-endpoint');
    await type(endpoint!, 'https://example.test/usage');

    expect(calls.at(-1)).toEqual({ endpoint: 'https://example.test/usage' });
  });
});
