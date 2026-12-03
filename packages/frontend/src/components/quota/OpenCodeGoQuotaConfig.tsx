import React from 'react';

import { Input } from '../ui/Input';

export interface OpenCodeGoQuotaConfigProps {
  options: Record<string, unknown>;
  onChange: (options: Record<string, unknown>) => void;
}

export const OpenCodeGoQuotaConfig: React.FC<OpenCodeGoQuotaConfigProps> = ({
  options,
  onChange,
}) => {
  // Blank means "unset": config-service only injects the provider's api_key when
  // options.apiKey is undefined, and an empty string fails the backend schema.
  const handleChange = (key: string, value: string) => {
    const next = { ...options };
    if (value.trim()) next[key] = value;
    else delete next[key];
    onChange(next);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-1">
        <label
          htmlFor="opencode-go-api-key"
          className="font-body text-text-secondary text-[13px] font-medium"
        >
          API Key (optional)
        </label>
        <Input
          id="opencode-go-api-key"
          type="password"
          value={(options.apiKey as string) ?? ''}
          onChange={(e) => handleChange('apiKey', e.target.value)}
          placeholder="oc_sk_..."
        />
        <span className="text-text-muted text-[10px]">
          Leave blank to use the provider's API key automatically. Set it only to override it for
          this quota check.
        </span>
      </div>

      <div className="flex flex-col gap-1">
        <label
          htmlFor="opencode-go-endpoint"
          className="font-body text-text-secondary text-[13px] font-medium"
        >
          Endpoint (optional)
        </label>
        <Input
          id="opencode-go-endpoint"
          value={(options.endpoint as string) ?? ''}
          onChange={(e) => handleChange('endpoint', e.target.value)}
          placeholder="https://opencode.ai/zen/go/v1/usage"
        />
        <span className="text-text-muted text-[10px]">
          Custom usage endpoint URL. Defaults to the standard OpenCode Go usage API.
        </span>
      </div>
    </div>
  );
};
