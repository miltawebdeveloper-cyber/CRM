'use client';

import { useQuery } from '@tanstack/react-query';
import { api, roleOf, tokenStore } from './api';
import { pushToast } from './toast';

/**
 * Who may take CRM data away as a file: CSV and Excel exports, the dashboard
 * snapshot, and recording downloads.
 *
 * Managers only. An employee works their leads on screen but does not carry the
 * book off as a spreadsheet or an audio file. Every role not named here — the
 * employee, the dormant `viewer`, any role added later — is refused, so a new
 * role starts without downloads until someone decides otherwise.
 *
 * The API holds the same rule (apps/crm-api/src/common/export-access.ts) and
 * enforces it on recording downloads and on the lead list, which gives a
 * refused role at most 100 leads a request and no whole-book reads. Change the
 * two together.
 */
export function canExport(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'team_leader';
}

/**
 * Whether to show export and download buttons to the signed-in user. False
 * until the user is known, so a button never flashes up for an employee while
 * the session loads.
 */
export function useCanExport(): boolean {
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: async () => (await api.get('/auth/me')).data, retry: false });
  return canExport(me?.role);
}

/**
 * The backstop inside every download helper. The buttons are hidden from
 * employees, but a download button added later that forgets to ask would
 * otherwise just work; this refuses it anyway.
 *
 * Plain function, not a hook — the helpers run outside React — so the role
 * comes from the session's access token. Returns true when the download may go
 * ahead; otherwise says why and returns false.
 */
export function allowDownload(): boolean {
  if (canExport(roleOf(tokenStore.access))) return true;
  pushToast('error', 'Downloads are turned off for your role.');
  return false;
}
