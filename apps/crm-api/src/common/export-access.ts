import { ForbiddenException } from '@nestjs/common';
import { Role } from '@crm/database';

/**
 * Who may take CRM data away as a file: CSV and Excel exports, the dashboard
 * snapshot, and recording downloads.
 *
 * Managers only. An employee works their leads on screen but does not carry the
 * book off as a spreadsheet or an audio file. Every role not named here — the
 * employee, the dormant `viewer`, any role added later — is refused, so a new
 * role starts without downloads until someone decides otherwise.
 *
 * The web app holds the same rule (apps/crm-web/lib/export-access.ts) to hide
 * the buttons; this copy is what the API enforces — on recording downloads,
 * and on the lead list, where a role refused here reads a page at a time
 * (LeadsService.findAll). Change the two together.
 */
export function canExport(role: Role | string | null | undefined): boolean {
  return role === Role.admin || role === Role.team_leader;
}

/** Refuse a download for a role that may not export. */
export function assertCanDownload(role: Role | string | null | undefined): void {
  if (!canExport(role)) throw new ForbiddenException('Downloads are turned off for your role');
}
