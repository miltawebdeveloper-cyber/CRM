import { describe, expect, it } from '@jest/globals';
import { ForbiddenException } from '@nestjs/common';
import { Role } from '@crm/database';
import { assertCanDownload, canExport } from './export-access.js';

/** Downloads are a manager's tool; everyone else is refused, including roles nobody has decided about yet. */
describe('canExport', () => {
  it.each([Role.admin, Role.team_leader])('lets %s export', (role) => {
    expect(canExport(role)).toBe(true);
  });

  it.each([Role.employee, Role.viewer, 'some_future_role', '', null, undefined])('refuses %p', (role) => {
    expect(canExport(role)).toBe(false);
  });
});

/** What the recording audio route runs on `download=1`, before any audio is fetched. */
describe('assertCanDownload', () => {
  it('refuses an employee with a 403', () => {
    expect(() => assertCanDownload(Role.employee)).toThrow(ForbiddenException);
    expect(() => assertCanDownload(Role.employee)).toThrow('Downloads are turned off for your role');
  });

  it('lets a team leader through', () => {
    expect(() => assertCanDownload(Role.team_leader)).not.toThrow();
  });
});
