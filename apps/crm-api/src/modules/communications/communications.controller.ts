import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Role } from '@crm/database';
import { CommunicationsService } from './communications.service.js';
import { CallHistoryService } from './call-history.service.js';
import { QuoSyncService } from './quo-sync.service.js';
import { CallInsightsService } from './call-insights.service.js';
import { CurrentUser, AuthUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { assertCanDownload } from '../../common/export-access.js';
import { SendSmsDto, CallByPhoneDto, HistoryQueryDto, CallResponseDto, CallingModeDto } from './dto/communications.dto.js';

/** PERM: recordings/transcripts/AI summaries are admin + team-leader only. */
const canViewRecordings = (role: Role) => role === Role.admin || role === Role.team_leader;

/** Lead communications — timeline + outbound SMS / click-to-call + analytics. */
@ApiTags('communications')
@ApiBearerAuth()
@Controller('communications')
export class CommunicationsController {
  constructor(
    private readonly comms: CommunicationsService,
    private readonly history: CallHistoryService,
    private readonly sync: QuoSyncService,
    private readonly insights: CallInsightsService,
  ) {}

  // Every lead-scoped route here follows the lead page's rule: an employee
  // reaches only leads they hold or closed (404 otherwise); managers any.
  @Get('lead/:id')
  async timeline(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    await this.comms.assertLeadAccess(id, user);
    return this.comms.getTimeline(id, canViewRecordings(user.role));
  }

  /**
   * `from` is an admin-only override, and only to a line assigned in this workspace.
   * Rate-limited per user (20 a minute): a script or a stuck button must not be
   * able to blast customers, which is also what carriers suspend a number for.
   */
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('lead/:id/sms')
  sendSms(@Param('id') id: string, @Body() dto: SendSmsDto, @CurrentUser() user: AuthUser) {
    return this.comms.sendSms(id, dto.body, { id: user.id, role: user.role }, dto.from);
  }

  @Post('lead/:id/call')
  startCall(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.comms.startCall(id, user.id, user.role);
  }

  /** Dial-pad call to a typed number (links it to the caller's own lead, if any, then dials). */
  @Post('call')
  callByPhone(@Body() dto: CallByPhoneDto, @CurrentUser() user: AuthUser) {
    return this.comms.startCallByPhone(dto.phone, user.id, user.role);
  }

  /**
   * Is dialling switched on? Read by every part of the UI that can place a call,
   * so a single admin toggle takes calling out of the whole CRM while the queue
   * workflow carries on. Readable by any signed-in user — they need to know why
   * the Call button is gone.
   */
  @Get('calling-mode')
  callingMode() {
    return this.comms.getCallingMode();
  }

  /** Turn calling off (lead-processing mode) or back on. Admin only. */
  @Roles(Role.admin)
  @Put('calling-mode')
  saveCallingMode(@Body() dto: CallingModeDto, @CurrentUser() user: AuthUser) {
    return this.comms.saveCallingMode(dto, user.id);
  }

  // The two 1-second polls. Counted per user (CrmThrottlerGuard), at 10/s —
  // room for several open tabs, where the 100/min default ran out with ONE tab
  // and a dashboard and turned the incoming-call popup into a stream of 429s.
  // Still bounded, so a runaway client can't hammer the database unchecked.

  /** Live state of an in-progress call — polled ~1s by the in-CRM call widget. */
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  @Get('call/:id/state')
  callState(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.comms.getCallState(id, user.id, user.role);
  }

  /** Polled by the incoming-call popup. Scoped to the caller — a user only ever
   *  sees the call ringing on their own Quo line, whatever their role. */
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  @Get('incoming/latest')
  latestIncoming(@CurrentUser() user: AuthUser) {
    return this.comms.latestIncoming(user.id);
  }

  /**
   * Is Quo's real-time webhook actually reaching the CRM? Returns when the last
   * provider push landed and its type. If `everReceived` is false, the incoming-
   * call popup can never fire live — no webhook is configured/accepted in Quo, and
   * inbound calls are arriving only via the 10-minute REST backfill. Admin/TL only.
   */
  @Get('webhook/health')
  @Roles(Role.admin, Role.team_leader)
  webhookHealth() {
    return this.comms.webhookHealth;
  }

  /**
   * Record the agent's response to the incoming-call popup (Attend / Decline).
   * Decline logs the decision — it cannot hang the call up, since OpenPhone has
   * no call-control API. The provider's webhook still supplies the final status.
   */
  @Post('call/:id/respond')
  respondToCall(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CallResponseDto, @CurrentUser() user: AuthUser) {
    return this.comms.respondToCall(id, user.id, user.role, dto.action);
  }

  /** Missed inbound calls for the dashboard widget (employees: own only). */
  @Get('missed')
  missed(@CurrentUser() user: AuthUser, @Query('limit') limit?: string) {
    // The dashboard widget wants a short list; the Calling Panel's Missed Calls
    // tab is a history and asks for more. Bounded either way.
    const take = Math.min(Math.max(Number(limit) || 20, 1), 200);
    return this.comms.getMissedCalls(user.id, user.role, take);
  }

  /** Communication analytics — managers only. */
  @Roles(Role.admin, Role.team_leader)
  @Get('analytics')
  analytics(@Query('period') period?: string) {
    return this.comms.getAnalytics(period);
  }

  // ── Calling Panel: Call Recordings tab ──

  /**
   * Calls that have a synced recording.
   * PERM: managers see all; an employee sees only the calls they made (scoped in
   * the service), so a rep can review their own work but not a colleague's.
   */
  @Get('recordings')
  recordings(@Query() q: HistoryQueryDto, @CurrentUser() user: AuthUser) {
    return this.history.listRecordings(q, { id: user.id, role: user.role });
  }

  /**
   * Stream a recording's audio. Proxied (rather than exposing the provider URL)
   * so the ownership rule is enforced here on every play/download.
   *
   * An employee may play their own calls but not download them: `download=1`
   * is refused before any audio is fetched (see common/export-access). Playing
   * still sends the audio to the browser, so this stops the easy route of
   * saving a file, not a determined capture of the sound.
   */
  @Get('recordings/:id/audio')
  async recordingAudio(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('download') download: string | undefined,
    @CurrentUser() user: AuthUser,
    @Res() res: Response,
  ) {
    if (download === '1') assertCanDownload(user.role);
    const audio = await this.history.recordingAudio(id, { id: user.id, role: user.role });
    res.setHeader('Content-Type', audio.mimeType);
    res.setHeader('Content-Length', audio.body.length);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader(
      'Content-Disposition',
      `${download === '1' ? 'attachment' : 'inline'}; filename="${audio.filename}"`,
    );
    res.end(audio.body);
  }

  // ── Calling Panel: AI Summary + Transcript ──

  /**
   * Full AI insight (structured summary + speaker-labelled transcript) for a call.
   * PERM: managers see any; an employee sees only their own — the insights service
   * enforces the same ownership rule as the recording audio proxy.
   */
  @Get('calls/:id/insight')
  insight(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.insights.getInsight(id, { id: user.id, role: user.role });
  }

  /** Regenerate one call's AI summary + transcript (manager or the call's owner). */
  @Post('calls/:id/insight/regenerate')
  regenerateInsight(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.insights.regenerate(id, { id: user.id, role: user.role });
  }

  /** Queue AI insight generation for every recorded call that lacks one — admin only. */
  @Roles(Role.admin)
  @Post('insights/backfill')
  backfillInsights() {
    return this.insights.backfillAll();
  }

  /** Progress of the insight generation queue. */
  @Roles(Role.admin, Role.team_leader)
  @Get('insights/status')
  insightsStatus() {
    return this.insights.backfillStatus;
  }

  // ── Calling Panel: SMS tab ──

  /** SMS history. Employees are scoped to their own leads by the service. */
  @Get('sms')
  sms(@Query() q: HistoryQueryDto, @CurrentUser() user: AuthUser) {
    return this.history.listSms(q, user);
  }

  /** Statuses present in the current view — populates the SMS status filter. */
  @Get('sms/statuses')
  smsStatuses(@Query() q: HistoryQueryDto, @CurrentUser() user: AuthUser) {
    return this.history.smsStatuses(q, user);
  }

  // ── Quo history sync ──

  /** Pull one lead's calls, recordings and SMS from Quo on demand. */
  @Post('sync/lead/:id')
  async syncLead(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    // Scoped like the rest: a sync spends the provider's rate limit and returns
    // the lead's history, so an employee may only sync a lead they hold.
    await this.comms.assertLeadAccess(id, user);
    return this.sync.syncLead(id);
  }

  /**
   * Start a full backfill — admin only. Returns as soon as the run is started:
   * a sweep walks every Quo conversation at 10 req/s and can take many minutes,
   * so the client polls `sync/status` rather than holding a request open.
   */
  @Roles(Role.admin)
  @Post('sync/all')
  syncAll() {
    return this.sync.startBackfill();
  }

  /** Progress of the current/last backfill. */
  @Roles(Role.admin, Role.team_leader)
  @Get('sync/status')
  syncStatus() {
    return this.sync.backfillStatus;
  }
}
