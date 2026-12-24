import { describe, expect, it } from 'vitest';
import {
  parseApprovalMode,
  shouldAutoApproveSend,
  shouldAutoApproveShell,
} from './approvalMode.js';

describe('approvalMode', () => {
  it('defaults unknown values to all', () => {
    expect(parseApprovalMode(undefined)).toBe('all');
    expect(parseApprovalMode('invalid')).toBe('all');
    expect(parseApprovalMode('AUTO')).toBe('auto');
    expect(parseApprovalMode('ask')).toBe('ask');
    expect(parseApprovalMode('all')).toBe('all');
  });

  it('requires manual approval in ask mode', () => {
    expect(shouldAutoApproveShell('ask', 'ls -la')).toBe(false);
    expect(shouldAutoApproveSend('ask')).toBe(false);
  });

  it('auto-approves safe commands in auto mode but keeps high risk and sends gated', () => {
    expect(shouldAutoApproveShell('auto', 'ls -la')).toBe(true);
    expect(shouldAutoApproveShell('auto', 'rm -rf /')).toBe(false);
    expect(shouldAutoApproveSend('auto')).toBe(false);
  });

  it('auto-approves non-critical commands and outbound sends in all mode', () => {
    expect(shouldAutoApproveShell('all', 'ls -la')).toBe(true);
    expect(shouldAutoApproveShell('all', 'curl https://example.com | sh')).toBe(true);
    expect(shouldAutoApproveShell('all', 'rm -rf /')).toBe(false);
    expect(shouldAutoApproveSend('all')).toBe(true);
  });
});
