/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { ACCESS_KEY, roleOf } from './api';
import { allowDownload, canExport } from './export-access';
import { downloadCsv } from './export';
import { subscribeToasts, type ToastItem } from './toast';
import { LeadExportButtons } from '@/components/lead-export-buttons';

/**
 * Employees may not take data away as a file. The buttons are hidden from them,
 * and every download helper refuses as well, so a button that forgets to ask
 * still downloads nothing.
 */

/** A token shaped like the API's access token. Unsigned: the browser never verifies it. */
function tokenFor(role: string): string {
  const b64url = (o: object) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ sub: 'u1', email: 'u1@example.test', role, typ: 'access' })}.sig`;
}

const signInAs = (role: string) => localStorage.setItem(ACCESS_KEY, tokenFor(role));

let toasts: ToastItem[] = [];
let unsubscribe: () => void = () => {};
beforeEach(() => {
  unsubscribe = subscribeToasts((items) => { toasts = items; });
});
afterEach(() => {
  unsubscribe();
  localStorage.clear();
  jest.restoreAllMocks();
});

describe('canExport', () => {
  it.each(['admin', 'team_leader'])('lets %s export', (role) => {
    expect(canExport(role)).toBe(true);
  });

  it.each(['employee', 'viewer', 'some_future_role', '', null, undefined])('refuses %p', (role) => {
    expect(canExport(role)).toBe(false);
  });
});

describe('roleOf', () => {
  it('reads the role an access token was issued for', () => {
    expect(roleOf(tokenFor('team_leader'))).toBe('team_leader');
  });

  it.each([null, undefined, '', 'not-a-token', 'a.!!!.c'])('is null for %p', (token) => {
    expect(roleOf(token)).toBeNull();
  });
});

describe('the download backstop', () => {
  it('refuses an employee, and says why', () => {
    signInAs('employee');
    expect(allowDownload()).toBe(false);
    expect(toasts.at(-1)).toMatchObject({ kind: 'error', message: 'Downloads are turned off for your role.' });
  });

  it('refuses when nobody is signed in', () => {
    expect(allowDownload()).toBe(false);
  });

  it('lets a manager through', () => {
    signInAs('admin');
    expect(allowDownload()).toBe(true);
  });

  it('stops downloadCsv writing a file for an employee', () => {
    signInAs('employee');
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    downloadCsv('leads', ['Name'], [['Acme']]);
    expect(click).not.toHaveBeenCalled();
  });

  it('lets downloadCsv write the file for a team leader', () => {
    signInAs('team_leader');
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    // jsdom has no object URLs.
    Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} });
    downloadCsv('leads', ['Name'], [['Acme']]);
    expect(click).toHaveBeenCalledTimes(1);
  });
});

describe('LeadExportButtons', () => {
  function renderAs(role: string) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryDefaults(['me'], { staleTime: Infinity });
    qc.setQueryData(['me'], { id: 'u1', role });
    render(
      <QueryClientProvider client={qc}>
        <LeadExportButtons query={{}} fileBase="leads" />
      </QueryClientProvider>,
    );
  }

  it('draws nothing for an employee', () => {
    renderAs('employee');
    expect(screen.queryByRole('button', { name: 'Export CSV' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Export Excel' })).toBeNull();
  });

  it('offers CSV and Excel to a manager', () => {
    renderAs('admin');
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Export Excel' })).toBeTruthy();
  });
});
