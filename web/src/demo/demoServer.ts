import {API_BASE_URL} from '../api/contract';
import type {CommunityCategory, CommunityComment, CommunityDirectConversation, CommunityDirectMessage, CommunityPost} from '../api/communityHttpClient';
import type {AdminUser, CompanyReview, UpdateAdminCompanyInput, UserStatus} from '../models/admin';
import type {AgentRankedCandidate, AgentRun} from '../models/agent';
import type {
  ApplicationStatus,
  AuditEvent,
  ConversationSummary,
  CreateInterviewRequest,
  CreateJobRequest,
  Interview,
  JobStatus,
  Message,
  RecruiterApplicationDetail,
  RecruiterApplicationSummary,
  RecruiterJobSummary,
  RecommendedApplicant,
  UpdateInterviewRequest,
} from '../models/recruiter';
import {DEMO_ADMIN_EMAIL, DEMO_SIGNED_OUT_KEY} from './config';
import {createInitialDemoState, type DemoState} from './seedData';

let state: DemoState = createInitialDemoState();

export function resetDemoState(): void {
  state = createInitialDemoState();
}

export function getDemoState(): DemoState {
  return state;
}

const nowIso = () => new Date().toISOString();

function nextId(prefix: string): string {
  state.nextId += 1;
  return `${prefix}_${state.nextId}`;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

function errorResponse(status: number, code: string, message: string, fieldErrors: Record<string, string> = {}): Response {
  return jsonResponse({
    error: {
      code,
      message,
      fieldErrors,
      requestId: nextId('demo_req'),
    },
  }, status);
}

function paginate<T>(items: T[], page: number, pageSize: number) {
  const safePage = Math.max(1, Number.isFinite(page) ? page : 1);
  const safeSize = Math.max(1, Math.min(100, Number.isFinite(pageSize) ? pageSize : 20));
  const start = (safePage - 1) * safeSize;
  const slice = items.slice(start, start + safeSize);
  return {
    data: slice,
    meta: {
      page: safePage,
      pageSize: safeSize,
      total: items.length,
      hasNext: start + slice.length < items.length,
    },
  };
}

function toSummary(app: RecruiterApplicationDetail): RecruiterApplicationSummary {
  return {
    applicationId: app.applicationId,
    jobId: app.jobId,
    status: app.status,
    appliedAt: app.appliedAt,
    updatedAt: app.updatedAt,
    version: app.version,
    candidate: app.candidate,
    jobTitle: app.jobTitle,
    matchScore: app.matchScore,
    owner: app.owner,
  };
}

function readJsonBody<T>(init?: RequestInit): T {
  if (!init?.body || typeof init.body !== 'string') return {} as T;
  try {
    return JSON.parse(init.body) as T;
  } catch {
    return {} as T;
  }
}

function makeTokens(prefix: string) {
  return {
    accessToken: `demo-access-${prefix}-${Date.now()}`,
    refreshToken: `demo-refresh-${prefix}-${Date.now()}`,
    expiresIn: 7200,
    refreshExpiresIn: 2592000,
  };
}

function syncJobApplicantCounts() {
  for (const job of state.jobs) {
    job.applicantCount = state.applications.filter(app => app.jobId === job.jobId).length;
  }
}

function appendAdminAudit(
  action: string,
  targetType: string,
  targetId: string,
  beforeState: string | null,
  afterState: string | null,
  reason: string,
) {
  state.adminAuditEvents.unshift({
    auditEventId: nextId('audit'),
    actorId: state.adminAccount.userId,
    actorName: state.adminAccount.fullName,
    action,
    targetType,
    targetId,
    beforeState,
    afterState,
    reason,
    requestId: nextId('req_audit'),
    occurredAt: nowIso(),
  });
}

function matchRoute(pathname: string, pattern: string): Record<string, string> | null {
  const pathParts = pathname.split('/').filter(Boolean);
  const patternParts = pattern.split('/').filter(Boolean);
  if (pathParts.length !== patternParts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < patternParts.length; i += 1) {
    const part = patternParts[i];
    if (part.startsWith(':')) {
      params[part.slice(1)] = decodeURIComponent(pathParts[i]);
    } else if (part !== pathParts[i]) {
      return null;
    }
  }
  return params;
}

function buildRecommendedApplicants(jobId: string): RecommendedApplicant[] {
  const eligible = state.applications
    .filter(app => app.jobId === jobId && (app.status === 'APPLIED' || app.status === 'IN_REVIEW' || app.status === 'INTERVIEW'))
    .sort((a, b) => (b.matchScore ?? 0) - (a.matchScore ?? 0));

  return eligible.map((app, index) => ({
    applicationId: app.applicationId,
    candidate: {
      candidateId: app.candidate.candidateId,
      fullName: app.candidate.fullName,
      headline: app.candidate.headline,
      avatarUrl: app.candidate.avatarUrl,
      location: app.candidate.location,
    },
    status: app.status,
    appliedAt: app.appliedAt,
    matchScore: app.matchScore ?? 75,
    rank: index + 1,
    matchAnalysis: {
      strongMatches: app.matchAnalysis?.strongMatches ?? ['Relevant engineering background'],
      gaps: app.matchAnalysis?.gaps ?? [],
      evidence: app.matchAnalysis?.evidence ?? ['Matched against role requirements'],
    },
  }));
}

function createAgentRunFromInstruction(input: {
  instruction: string;
  conversationId?: string;
  jobId?: string;
  timezone?: string;
}): AgentRun {
  const ts = nowIso();
  const convId = input.conversationId || nextId('agent_conv');
  const runId = nextId('run_demo');
  const lower = input.instruction.toLowerCase();
  const timezone = input.timezone || 'Asia/Singapore';

  const existingRuns = state.agentRunsByConversation[convId] ?? [];
  const lastScreeningJobId = [...existingRuns].reverse().find(r => r.screening)?.screening?.jobId;

  const isScheduleIntent = /schedule|interview|book|invite|面试|预约|安排/.test(lower);
  const isScreenIntent = /screen|rank|candidate|find|top|recommend|match|筛选|推荐|候选人/.test(lower);

  let run: AgentRun;

  if (isScheduleIntent) {
    // Pick referenced candidate or top unscheduled candidate
    let targetApp = state.applications.find(app =>
      lower.includes(app.candidate.fullName.toLowerCase()) ||
      lower.includes(app.candidate.fullName.split(' ')[0].toLowerCase()),
    );
    if (!targetApp) {
      const rankMatch = /#(\d+)/.exec(lower);
      const jobId = input.jobId || lastScreeningJobId || state.jobs[0].jobId;
      const ranked = buildRecommendedApplicants(jobId);
      const rankIdx = rankMatch ? Math.max(0, Number(rankMatch[1]) - 1) : 0;
      const picked = ranked[rankIdx] ?? ranked[0];
      targetApp = picked
        ? state.applications.find(app => app.applicationId === picked.applicationId)
        : state.applications[0];
    }
    const app = targetApp ?? state.applications[0];
    const scheduledAt = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    scheduledAt.setUTCHours(6, 0, 0, 0);

    run = {
      runId,
      conversationId: convId,
      instruction: input.instruction,
      status: 'AWAITING_CONFIRMATION',
      confirmationStatus: 'PENDING',
      target: {type: 'APPLICATION', id: app.applicationId},
      steps: [
        {
          sequence: 1,
          type: 'TOOL_CALL',
          tool: 'resolve_application_context',
          status: 'COMPLETED',
          inputSummary: `Lookup candidate "${app.candidate.fullName}"`,
          outputSummary: `Found ${app.applicationId} (${app.jobTitle}, current status: ${app.status})`,
          errorCode: null,
          durationMs: 29,
          createdAt: ts,
        },
        {
          sequence: 2,
          type: 'PLAN_PREVIEW',
          tool: 'schedule_interview',
          status: 'AWAITING_CONFIRMATION',
          inputSummary: `Propose 45m ONLINE interview (${timezone})`,
          outputSummary: 'Action preview generated — explicit confirmation required before execution',
          errorCode: null,
          durationMs: 48,
          createdAt: ts,
        },
      ],
      preview: {
        confirmationId: nextId('conf'),
        targetType: 'APPLICATION',
        targetId: app.applicationId,
        expectedVersion: app.version,
        expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
        changes: [
          {field: 'status', oldValue: app.status, newValue: 'INTERVIEW'},
          {field: 'mode', oldValue: app.interview?.mode ?? null, newValue: 'ONLINE'},
          {field: 'scheduledAt', oldValue: app.interview?.scheduledAt ?? null, newValue: scheduledAt.toISOString()},
          {field: 'timezone', oldValue: app.interview?.timezone ?? null, newValue: timezone},
          {field: 'durationMinutes', oldValue: app.interview?.durationMinutes ?? null, newValue: 45},
        ],
      },
      result: null,
      screening: null,
      message: `Prepared an online interview preview for ${app.candidate.fullName} (${app.jobTitle}). Review the changes below and click Confirm to execute.`,
      errorCode: null,
      version: 1,
      createdAt: ts,
      updatedAt: ts,
    };
  } else if (isScreenIntent) {
    const matchedJob =
      (input.jobId ? state.jobs.find(j => j.jobId === input.jobId) : undefined) ??
      state.jobs.find(j => lower.includes(j.title.toLowerCase())) ??
      state.jobs.find(j => j.title.toLowerCase().split(/\s+/).some(word => word.length > 3 && lower.includes(word))) ??
      state.jobs[0];

    let rankedApps = buildRecommendedApplicants(matchedJob.jobId);
    if (rankedApps.length === 0) {
      rankedApps = state.applications
        .filter(app => app.status !== 'REJECTED' && app.status !== 'WITHDRAWN')
        .sort((a, b) => (b.matchScore ?? 0) - (a.matchScore ?? 0))
        .slice(0, 3)
        .map((app, index) => ({
          applicationId: app.applicationId,
          candidate: {
            candidateId: app.candidate.candidateId,
            fullName: app.candidate.fullName,
            headline: app.candidate.headline,
            avatarUrl: app.candidate.avatarUrl,
            location: app.candidate.location,
          },
          status: app.status,
          appliedAt: app.appliedAt,
          matchScore: app.matchScore ?? 85,
          rank: index + 1,
          matchAnalysis: {
            strongMatches: app.matchAnalysis?.strongMatches ?? ['Strong relevant engineering experience'],
            gaps: app.matchAnalysis?.gaps ?? [],
            evidence: app.matchAnalysis?.evidence ?? [],
          },
        }));
    }

    const ranked: AgentRankedCandidate[] = rankedApps.map(item => ({
      candidateId: item.candidate.candidateId,
      applicationId: item.applicationId,
      fullName: item.candidate.fullName,
      applicationStatus: item.status,
      rank: item.rank,
      strongMatches: item.matchAnalysis.strongMatches,
      gaps: item.matchAnalysis.gaps,
      recommendation: `ML Fit Score ${item.matchScore}/100 — ${item.matchAnalysis.evidence[0] ?? 'Aligned with role requirements.'}`,
    }));

    run = {
      runId,
      conversationId: convId,
      instruction: input.instruction,
      status: 'COMPLETED',
      confirmationStatus: 'NOT_REQUIRED',
      target: {type: 'JOB', id: matchedJob.jobId},
      steps: [
        {
          sequence: 1,
          type: 'TOOL_CALL',
          tool: 'resolve_recruiter_job',
          status: 'COMPLETED',
          inputSummary: `Query from instruction: "${input.instruction}"`,
          outputSummary: `Matched ${matchedJob.jobId} (${matchedJob.title})`,
          errorCode: null,
          durationMs: 36,
          createdAt: ts,
        },
        {
          sequence: 2,
          type: 'TOOL_CALL',
          tool: 'rank_applicants_ml',
          status: 'COMPLETED',
          inputSummary: `jobId=${matchedJob.jobId}, model=hybrid-hgb-bge-v2.4`,
          outputSummary: `Ranked ${ranked.length} candidate${ranked.length === 1 ? '' : 's'} by hybrid match score`,
          errorCode: null,
          durationMs: 58,
          createdAt: ts,
        },
      ],
      preview: null,
      result: null,
      screening: {
        jobId: matchedJob.jobId,
        jobTitle: matchedJob.title,
        ranked,
        message: `Screened ${ranked.length} top candidate${ranked.length === 1 ? '' : 's'} for ${matchedJob.title} using HireX hybrid ML ranking.`,
      },
      message: `Completed candidate screening for ${matchedJob.title}. You can schedule an interview (with preview & confirmation) or start a direct conversation with any ranked candidate.`,
      errorCode: null,
      version: 1,
      createdAt: ts,
      updatedAt: ts,
    };
  } else {
    run = {
      runId,
      conversationId: convId,
      instruction: input.instruction,
      status: 'NO_ACTION_REQUIRED',
      confirmationStatus: 'NOT_REQUIRED',
      target: null,
      steps: [
        {
          sequence: 1,
          type: 'PLAN_SUMMARY',
          tool: null,
          status: 'COMPLETED',
          inputSummary: 'Classify recruiter intent',
          outputSummary: 'Informational guidance — no state mutation required',
          errorCode: null,
          durationMs: 24,
          createdAt: ts,
        },
      ],
      preview: null,
      result: null,
      screening: null,
      message: 'I am the HireX Recruiter AI Agent. Try asking me to:\n1. "Screen candidates for the AI Backend Engineer role" — runs the hybrid ML ranker with explainable strong matches & gaps.\n2. "Schedule an interview with the #1 candidate (Yan Bohao)" — prepares a previewed interview change that executes only after your explicit confirmation.\n3. Start proactive candidate outreach straight from ranked results.',
      errorCode: null,
      version: 1,
      createdAt: ts,
      updatedAt: ts,
    };
  }

  state.agentRunsById[run.runId] = run;
  state.agentRunsByConversation[convId] = [...existingRuns, run];

  const existingSummaryIdx = state.agentConversations.findIndex(c => c.conversationId === convId);
  const summary = {
    conversationId: convId,
    lastInstruction: run.instruction,
    lastMessage: run.message,
    updatedAt: run.updatedAt,
  };
  if (existingSummaryIdx >= 0) {
    state.agentConversations.splice(existingSummaryIdx, 1);
  }
  state.agentConversations.unshift(summary);

  return run;
}

export async function handleDemoRequest(urlStr: string, init?: RequestInit): Promise<Response> {
  // Subtle realistic latency so loading transitions feel natural without slowing UX
  await new Promise(resolve => setTimeout(resolve, 60));

  const url = new URL(urlStr, window.location.origin);
  const basePrefix = API_BASE_URL.startsWith('http')
    ? new URL(API_BASE_URL).pathname.replace(/\/$/, '')
    : API_BASE_URL.replace(/\/$/, '');
  const pathname = url.pathname.startsWith(basePrefix)
    ? url.pathname.slice(basePrefix.length) || '/'
    : url.pathname;
  const method = (init?.method ?? 'GET').toUpperCase();
  const query = url.searchParams;

  // ---------- AUTH ----------
  if (pathname === '/auth/login' && method === 'POST') {
    const body = readJsonBody<{email?: string; password?: string}>(init);
    const email = (body.email ?? '').trim().toLowerCase();
    const isAdmin = email === DEMO_ADMIN_EMAIL.toLowerCase() || email.includes('admin');
    try {
      window.sessionStorage.removeItem(DEMO_SIGNED_OUT_KEY);
    } catch {
      // ignore
    }
    if (isAdmin) {
      return jsonResponse({
        data: {
          ...makeTokens('admin'),
          user: state.adminAccount,
        },
      });
    }
    return jsonResponse({
      data: {
        ...makeTokens('recruiter'),
        user: {
          userId: state.recruiterProfile.userId,
          role: 'RECRUITER',
          fullName: state.recruiterProfile.fullName,
          email: email || state.recruiterProfile.email,
          avatarUrl: state.recruiterProfile.avatarUrl,
          permissions: [],
          company: {companyId: state.company.companyId, name: state.company.name},
          createdAt: state.recruiterProfile.createdAt,
          updatedAt: state.recruiterProfile.updatedAt,
        },
      },
    });
  }

  if (pathname === '/auth/register' && method === 'POST') {
    const body = readJsonBody<{fullName?: string; companyName?: string; email?: string}>(init);
    const ts = nowIso();
    if (body.fullName?.trim()) {
      state.recruiterProfile.fullName = body.fullName.trim();
      state.recruiterUser.fullName = body.fullName.trim();
    }
    if (body.companyName?.trim()) {
      state.company.name = body.companyName.trim();
      state.recruiterProfile.company.name = body.companyName.trim();
    }
    if (body.email?.trim()) {
      state.recruiterProfile.email = body.email.trim();
      state.recruiterUser.email = body.email.trim();
    }
    state.recruiterProfile.updatedAt = ts;
    try {
      window.sessionStorage.removeItem(DEMO_SIGNED_OUT_KEY);
    } catch {
      // ignore
    }
    return jsonResponse({
      data: {
        ...makeTokens('recruiter'),
        user: {
          userId: state.recruiterProfile.userId,
          role: 'RECRUITER',
          fullName: state.recruiterProfile.fullName,
          email: state.recruiterProfile.email,
          avatarUrl: state.recruiterProfile.avatarUrl,
          permissions: [],
          company: {companyId: state.company.companyId, name: state.company.name},
          createdAt: state.recruiterProfile.createdAt,
          updatedAt: ts,
        },
      },
    }, 201);
  }

  if (pathname === '/auth/refresh' && method === 'POST') {
    return jsonResponse({data: makeTokens('refresh')});
  }

  if (pathname === '/auth/logout' && method === 'POST') {
    try {
      window.sessionStorage.setItem(DEMO_SIGNED_OUT_KEY, 'true');
    } catch {
      // ignore
    }
    return new Response(null, {status: 204});
  }

  if ((pathname === '/auth/password-reset/request' || pathname === '/auth/password-reset/confirm') && method === 'POST') {
    return jsonResponse({data: {ok: true}});
  }

  // ---------- RECRUITER DASHBOARD & PROFILE ----------
  if (pathname === '/recruiter/dashboard' && method === 'GET') {
    syncJobApplicantCounts();
    return jsonResponse({
      data: {
        metrics: {
          activeJobs: state.jobs.filter(j => j.status === 'ACTIVE').length,
          appliedApplications: state.applications.filter(a => a.status === 'APPLIED').length,
          inReviewApplications: state.applications.filter(a => a.status === 'IN_REVIEW').length,
          interviewApplications: state.applications.filter(a => a.status === 'INTERVIEW').length,
          companyVerificationStatus: state.company.verificationStatus ?? 'APPROVED',
        },
        recentApplications: [...state.applications]
          .sort((a, b) => b.appliedAt.localeCompare(a.appliedAt))
          .slice(0, 5)
          .map(toSummary),
        recentJobs: [...state.jobs]
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .slice(0, 5),
      },
    });
  }

  if (pathname === '/recruiter/profile' && method === 'GET') {
    return jsonResponse({data: state.recruiterProfile});
  }

  if (pathname === '/recruiter/profile' && method === 'PATCH') {
    const body = readJsonBody<{fullName?: string; title?: string; bio?: string | null}>(init);
    const ts = nowIso();
    if (typeof body.fullName === 'string' && body.fullName.trim()) {
      state.recruiterProfile.fullName = body.fullName.trim();
      state.recruiterUser.fullName = body.fullName.trim();
    }
    if (typeof body.title === 'string' && body.title.trim()) {
      state.recruiterProfile.title = body.title.trim();
    }
    if (body.bio !== undefined) {
      state.recruiterProfile.bio = body.bio;
    }
    state.recruiterProfile.updatedAt = ts;
    return jsonResponse({data: state.recruiterProfile});
  }

  if (pathname === '/profile/avatar' && method === 'POST') {
    let avatarUrl = '';
    let contentType: 'image/png' | 'image/jpeg' = 'image/png';
    let sizeBytes = 1024;
    if (init?.body instanceof FormData) {
      const file = init.body.get('file');
      if (file instanceof File) {
        avatarUrl = URL.createObjectURL(file);
        contentType = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
        sizeBytes = file.size || 1024;
      }
    }
    const ts = nowIso();
    state.recruiterProfile.avatarUrl = avatarUrl || null;
    state.recruiterUser.avatarUrl = avatarUrl || null;
    return jsonResponse({
      data: {
        userId: state.recruiterProfile.userId,
        avatarUrl,
        contentType,
        sizeBytes,
        updatedAt: ts,
      },
    });
  }

  if (pathname === '/profile/avatar' && method === 'DELETE') {
    state.recruiterProfile.avatarUrl = null;
    state.recruiterUser.avatarUrl = null;
    return new Response(null, {status: 204});
  }

  // ---------- GOOGLE OAUTH ----------
  if (pathname === '/recruiter/google-oauth/status' && method === 'GET') {
    return jsonResponse({data: state.googleConnection});
  }

  if (pathname === '/recruiter/google-oauth/authorize' && method === 'POST') {
    state.googleConnection = {
      connected: true,
      status: 'CONNECTED',
      connectedAt: nowIso(),
    };
    const baseHref = window.location.href.split('#')[0];
    return jsonResponse({
      data: {
        authorizationUrl: `${baseHref}#/recruiter/google-oauth?googleOAuth=connected`,
      },
    });
  }

  if (pathname === '/recruiter/google-oauth' && method === 'DELETE') {
    state.googleConnection = {
      connected: false,
      status: 'DISCONNECTED',
      connectedAt: null,
    };
    return new Response(null, {status: 204});
  }

  // ---------- JOBS ----------
  if (pathname === '/recruiter/jobs' && method === 'GET') {
    syncJobApplicantCounts();
    let items = [...state.jobs];
    const q = query.get('q')?.trim().toLowerCase();
    const status = query.get('status');
    const employmentType = query.get('employmentType');
    const location = query.get('location')?.trim().toLowerCase();
    if (q) {
      items = items.filter(j =>
        j.title.toLowerCase().includes(q) ||
        j.description.toLowerCase().includes(q) ||
        j.skills.some(s => s.toLowerCase().includes(q)),
      );
    }
    if (status) items = items.filter(j => j.status === status);
    if (employmentType) items = items.filter(j => j.employmentType === employmentType);
    if (location) items = items.filter(j => j.location.toLowerCase().includes(location));
    items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return jsonResponse(paginate(items, Number(query.get('page') ?? 1), Number(query.get('pageSize') ?? 20)));
  }

  if (pathname === '/recruiter/jobs' && method === 'POST') {
    const body = readJsonBody<CreateJobRequest>(init);
    const ts = nowIso();
    const newJob: RecruiterJobSummary = {
      jobId: nextId('job'),
      title: body.title,
      company: state.company,
      employmentType: body.employmentType,
      workplaceType: body.workplaceType,
      location: body.location,
      salary: body.salary,
      description: body.description,
      requirements: body.requirements ?? [],
      skills: body.skills ?? [],
      deadline: body.deadline ?? null,
      visibility: body.visibility ?? 'PUBLIC',
      status: 'DRAFT',
      publishedAt: null,
      version: 1,
      createdAt: ts,
      updatedAt: ts,
      applicantCount: 0,
      owner: state.recruiterUser,
    };
    state.jobs.unshift(newJob);
    return jsonResponse({data: newJob}, 201);
  }

  {
    const params = matchRoute(pathname, '/recruiter/jobs/:jobId/applicant-recommendations');
    if (params && method === 'GET') {
      const ranked = buildRecommendedApplicants(params.jobId);
      const paged = paginate(ranked, Number(query.get('page') ?? 1), Number(query.get('pageSize') ?? 20));
      return jsonResponse({
        data: paged.data,
        meta: {
          source: 'MODEL',
          modelVersion: 'hybrid-hgb-bge-v2.4',
          featureVersion: 'feat-2026.08',
          modelStatus: 'ACTIVE',
          inferenceMs: 38,
          generatedAt: nowIso(),
          ...paged.meta,
        },
      });
    }
  }

  {
    const params = matchRoute(pathname, '/recruiter/jobs/:jobId/publish');
    if (params && method === 'POST') {
      const job = state.jobs.find(j => j.jobId === params.jobId);
      if (!job) return errorResponse(404, 'JOB_NOT_FOUND', 'Job not found.');
      const ts = nowIso();
      job.status = 'ACTIVE';
      job.publishedAt = job.publishedAt ?? ts;
      job.version += 1;
      job.updatedAt = ts;
      return jsonResponse({data: job});
    }
  }

  {
    const params = matchRoute(pathname, '/recruiter/jobs/:jobId/status');
    if (params && method === 'POST') {
      const job = state.jobs.find(j => j.jobId === params.jobId);
      if (!job) return errorResponse(404, 'JOB_NOT_FOUND', 'Job not found.');
      const body = readJsonBody<{status: JobStatus}>(init);
      const ts = nowIso();
      job.status = body.status;
      if (body.status === 'ACTIVE' && !job.publishedAt) job.publishedAt = ts;
      job.version += 1;
      job.updatedAt = ts;
      return jsonResponse({data: job});
    }
  }

  {
    const params = matchRoute(pathname, '/recruiter/jobs/:jobId');
    if (params) {
      const job = state.jobs.find(j => j.jobId === params.jobId);
      if (!job) return errorResponse(404, 'JOB_NOT_FOUND', 'Job not found.');
      if (method === 'GET') {
        syncJobApplicantCounts();
        return jsonResponse({data: job});
      }
      if (method === 'PATCH') {
        const body = readJsonBody<Partial<CreateJobRequest>>(init);
        Object.assign(job, {
          title: body.title ?? job.title,
          employmentType: body.employmentType ?? job.employmentType,
          workplaceType: body.workplaceType ?? job.workplaceType,
          location: body.location ?? job.location,
          salary: body.salary ?? job.salary,
          description: body.description ?? job.description,
          requirements: body.requirements ?? job.requirements,
          skills: body.skills ?? job.skills,
          deadline: body.deadline !== undefined ? body.deadline : job.deadline,
          visibility: body.visibility ?? job.visibility,
          version: job.version + 1,
          updatedAt: nowIso(),
        });
        return jsonResponse({data: job});
      }
    }
  }

  // ---------- APPLICATIONS & INTERVIEWS ----------
  if (pathname === '/recruiter/applications' && method === 'GET') {
    const jobId = query.get('jobId')?.trim();
    const q = query.get('q')?.trim().toLowerCase();
    const status = query.get('status') as ApplicationStatus | null;
    const sort = query.get('sort');

    let scoped = [...state.applications];
    if (jobId) scoped = scoped.filter(a => a.jobId === jobId);
    if (q) {
      scoped = scoped.filter(a =>
        a.candidate.fullName.toLowerCase().includes(q) ||
        a.candidate.email.toLowerCase().includes(q) ||
        a.jobTitle.toLowerCase().includes(q),
      );
    }

    const counts = {
      applied: scoped.filter(a => a.status === 'APPLIED').length,
      inReview: scoped.filter(a => a.status === 'IN_REVIEW').length,
      interview: scoped.filter(a => a.status === 'INTERVIEW').length,
      offered: scoped.filter(a => a.status === 'OFFERED').length,
      rejected: scoped.filter(a => a.status === 'REJECTED').length,
    };

    let filtered = status ? scoped.filter(a => a.status === status) : scoped;
    if (sort === 'matchScore_desc') {
      filtered = [...filtered].sort((a, b) => (b.matchScore ?? 0) - (a.matchScore ?? 0));
    } else {
      filtered = [...filtered].sort((a, b) => b.appliedAt.localeCompare(a.appliedAt));
    }

    const paged = paginate(filtered.map(toSummary), Number(query.get('page') ?? 1), Number(query.get('pageSize') ?? 20));
    return jsonResponse({data: paged.data, meta: {...paged.meta, counts}});
  }

  {
    const params = matchRoute(pathname, '/recruiter/applications/:applicationId/transitions');
    if (params && method === 'POST') {
      const app = state.applications.find(a => a.applicationId === params.applicationId);
      if (!app) return errorResponse(404, 'APPLICATION_NOT_FOUND', 'Application not found.');
      const body = readJsonBody<{toStatus: ApplicationStatus; reason: string}>(init);
      const ts = nowIso();
      const event: AuditEvent = {
        eventId: nextId('evt'),
        actorId: state.recruiterUser.userId,
        companyId: state.company.companyId,
        fromStatus: app.status,
        toStatus: body.toStatus,
        occurredAt: ts,
        reason: body.reason || null,
        requestId: nextId('req'),
      };
      app.status = body.toStatus;
      app.version += 1;
      app.updatedAt = ts;
      app.timeline.push(event);
      return jsonResponse({data: {application: app, event}});
    }
  }

  {
    const params = matchRoute(pathname, '/recruiter/applications/:applicationId/interviews');
    if (params && method === 'POST') {
      const app = state.applications.find(a => a.applicationId === params.applicationId);
      if (!app) return errorResponse(404, 'APPLICATION_NOT_FOUND', 'Application not found.');
      const body = readJsonBody<CreateInterviewRequest>(init);
      const ts = nowIso();
      const useMeet = body.meetingProvider === 'GOOGLE_MEET';
      const interview: Interview = {
        interviewId: nextId('int'),
        applicationId: app.applicationId,
        scheduledAt: body.scheduledAt,
        timezone: body.timezone,
        durationMinutes: body.durationMinutes,
        mode: body.mode,
        locationOrMeetingUrl: useMeet
          ? 'https://meet.google.com/hirex-demo-call'
          : (body.locationOrMeetingUrl ?? null),
        note: body.note ?? null,
        status: 'SCHEDULED',
        version: 1,
        createdAt: ts,
        updatedAt: ts,
        meetingProvider: body.meetingProvider ?? 'MANUAL',
        meetingSyncStatus: useMeet ? 'READY' : 'NOT_APPLICABLE',
      };
      app.interview = interview;
      if (app.status !== 'INTERVIEW') {
        app.timeline.push({
          eventId: nextId('evt'),
          actorId: state.recruiterUser.userId,
          companyId: state.company.companyId,
          fromStatus: app.status,
          toStatus: 'INTERVIEW',
          occurredAt: ts,
          reason: 'Interview scheduled',
          requestId: nextId('req'),
        });
        app.status = 'INTERVIEW';
      }
      app.version += 1;
      app.updatedAt = ts;
      return jsonResponse({data: interview}, 201);
    }
  }

  {
    const params = matchRoute(pathname, '/recruiter/interviews/:interviewId');
    if (params && method === 'PATCH') {
      const app = state.applications.find(a => a.interview?.interviewId === params.interviewId);
      if (!app?.interview) return errorResponse(404, 'INTERVIEW_NOT_FOUND', 'Interview not found.');
      const body = readJsonBody<UpdateInterviewRequest>(init);
      const ts = nowIso();
      Object.assign(app.interview, {
        scheduledAt: body.scheduledAt ?? app.interview.scheduledAt,
        timezone: body.timezone ?? app.interview.timezone,
        durationMinutes: body.durationMinutes ?? app.interview.durationMinutes,
        mode: body.mode ?? app.interview.mode,
        locationOrMeetingUrl: body.locationOrMeetingUrl !== undefined ? body.locationOrMeetingUrl : app.interview.locationOrMeetingUrl,
        note: body.note !== undefined ? body.note : app.interview.note,
        status: body.status ?? app.interview.status,
        version: app.interview.version + 1,
        updatedAt: ts,
      });
      app.updatedAt = ts;
      return jsonResponse({data: app.interview});
    }
  }

  {
    const params = matchRoute(pathname, '/recruiter/applications/:applicationId');
    if (params && method === 'GET') {
      const app = state.applications.find(a => a.applicationId === params.applicationId);
      if (!app) return errorResponse(404, 'APPLICATION_NOT_FOUND', 'Application not found.');
      return jsonResponse({data: app});
    }
  }

  // ---------- CONVERSATIONS & MESSAGES ----------
  if (pathname === '/recruiter/conversations' && method === 'GET') {
    const applicationId = query.get('applicationId');
    let items = [...state.conversations];
    if (applicationId) {
      items = items.filter(c => c.applicationId === applicationId);
      if (items.length === 0) {
        const app = state.applications.find(a => a.applicationId === applicationId);
        if (app) {
          const ts = nowIso();
          const convId = nextId('conv');
          const participant = {
            userId: app.candidate.candidateId,
            fullName: app.candidate.fullName,
            avatarUrl: app.candidate.avatarUrl,
            title: app.candidate.headline,
            company: null,
            online: true,
          };
          const created: ConversationSummary = {
            conversationId: convId,
            conversationType: 'APPLICATION',
            applicationId: app.applicationId,
            jobId: app.jobId,
            createdAt: ts,
            updatedAt: ts,
            participant,
            lastMessage: null,
            unreadCount: 0,
            jobTitle: app.jobTitle,
          };
          state.conversations.unshift(created);
          state.conversationDetails[convId] = {
            conversationId: convId,
            conversationType: 'APPLICATION',
            applicationId: app.applicationId,
            jobId: app.jobId,
            createdAt: ts,
            updatedAt: ts,
            participant,
            context: null,
          };
          state.messagesByConversation[convId] = [];
          items = [created];
        }
      }
    }
    items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return jsonResponse(paginate(items, Number(query.get('page') ?? 1), Number(query.get('pageSize') ?? 100)));
  }

  {
    const params = matchRoute(pathname, '/recruiter/conversations/:conversationId/messages/attachment');
    if (params && method === 'POST') {
      const convId = params.conversationId;
      let bodyText = '';
      let clientMessageId: string | null = null;
      let fileName = 'attachment.txt';
      let contentType = 'text/plain';
      let sizeBytes = 128;
      let fileContent = 'Demo attachment preview';
      if (init?.body instanceof FormData) {
        bodyText = String(init.body.get('body') ?? '');
        clientMessageId = String(init.body.get('clientMessageId') ?? '') || null;
        const file = init.body.get('file');
        if (file instanceof File) {
          fileName = file.name;
          contentType = file.type || 'application/octet-stream';
          sizeBytes = file.size || 128;
          fileContent = await file.text().catch(() => fileName);
        }
      }
      const ts = nowIso();
      const msg: Message = {
        messageId: nextId('msg'),
        conversationId: convId,
        body: bodyText,
        senderType: 'RECRUITER',
        sentAt: ts,
        clientMessageId,
        deliveryStatus: 'SENT',
        attachment: {
          attachmentId: nextId('att'),
          fileName,
          sizeBytes,
          contentType,
        },
      };
      state.messagesByConversation[convId] = [...(state.messagesByConversation[convId] ?? []), msg];
      state.attachmentBlobs[`${convId}:${msg.messageId}`] = {content: fileContent, contentType, fileName};
      const conv = state.conversations.find(c => c.conversationId === convId);
      if (conv) {
        conv.lastMessage = msg;
        conv.updatedAt = ts;
      }
      return jsonResponse({data: msg}, 201);
    }
  }

  {
    const params = matchRoute(pathname, '/recruiter/conversations/:conversationId/messages/:messageId/attachment');
    if (params && method === 'GET') {
      const stored = state.attachmentBlobs[`${params.conversationId}:${params.messageId}`];
      const content = stored?.content ?? 'HireX Interactive Demo Attachment';
      const contentType = stored?.contentType ?? 'text/plain';
      return new Response(new Blob([content], {type: contentType}), {
        status: 200,
        headers: {'Content-Type': contentType},
      });
    }
  }

  {
    const params = matchRoute(pathname, '/recruiter/conversations/:conversationId/messages');
    if (params) {
      const convId = params.conversationId;
      if (method === 'GET') {
        const list = state.messagesByConversation[convId] ?? [];
        return jsonResponse({data: list, meta: {nextCursor: null, hasMore: false}});
      }
      if (method === 'POST') {
        const body = readJsonBody<{body: string; clientMessageId?: string}>(init);
        const ts = nowIso();
        const msg: Message = {
          messageId: nextId('msg'),
          conversationId: convId,
          body: body.body,
          senderType: 'RECRUITER',
          sentAt: ts,
          clientMessageId: body.clientMessageId ?? null,
          deliveryStatus: 'SENT',
          attachment: null,
        };
        state.messagesByConversation[convId] = [...(state.messagesByConversation[convId] ?? []), msg];
        const conv = state.conversations.find(c => c.conversationId === convId);
        if (conv) {
          conv.lastMessage = msg;
          conv.updatedAt = ts;
        }
        return jsonResponse({data: msg}, 201);
      }
    }
  }

  {
    const params = matchRoute(pathname, '/recruiter/conversations/:conversationId/read-state');
    if (params && method === 'PUT') {
      const conv = state.conversations.find(c => c.conversationId === params.conversationId);
      if (conv) conv.unreadCount = 0;
      return new Response(null, {status: 204});
    }
  }

  {
    const params = matchRoute(pathname, '/recruiter/conversations/:conversationId');
    if (params && method === 'GET') {
      const detail = state.conversationDetails[params.conversationId];
      if (!detail) return errorResponse(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
      return jsonResponse({data: detail});
    }
  }

  // ---------- AI AGENT ----------
  if (pathname === '/agent/conversations' && method === 'GET') {
    return jsonResponse({data: state.agentConversations});
  }

  {
    const params = matchRoute(pathname, '/agent/conversations/:conversationId');
    if (params) {
      const convId = params.conversationId;
      if (method === 'GET') {
        return jsonResponse({
          data: {
            conversationId: convId,
            runs: state.agentRunsByConversation[convId] ?? [],
          },
        });
      }
      if (method === 'DELETE') {
        state.agentConversations = state.agentConversations.filter(c => c.conversationId !== convId);
        delete state.agentRunsByConversation[convId];
        return new Response(null, {status: 204});
      }
    }
  }

  if (pathname === '/agent/runs' && method === 'POST') {
    const body = readJsonBody<{instruction: string; conversationId?: string; jobId?: string; timezone?: string}>(init);
    const run = createAgentRunFromInstruction(body);
    return jsonResponse({data: run}, 201);
  }

  {
    const params = matchRoute(pathname, '/agent/runs/:runId/confirm');
    if (params && method === 'POST') {
      const run = state.agentRunsById[params.runId];
      if (!run) return errorResponse(404, 'AGENT_RUN_NOT_FOUND', 'Agent run not found.');
      const ts = nowIso();
      const targetId = run.preview?.targetId ?? run.target?.id ?? 'app_001';
      const app = state.applications.find(a => a.applicationId === targetId);
      const prevVersion = app?.version ?? 1;
      if (app) {
        const scheduledChange = run.preview?.changes.find(c => c.field === 'scheduledAt');
        const tzChange = run.preview?.changes.find(c => c.field === 'timezone');
        const durationChange = run.preview?.changes.find(c => c.field === 'durationMinutes');
        app.interview = {
          interviewId: nextId('int'),
          applicationId: app.applicationId,
          scheduledAt: String(scheduledChange?.newValue ?? '2026-08-20T06:00:00Z'),
          timezone: String(tzChange?.newValue ?? 'Asia/Singapore'),
          durationMinutes: Number(durationChange?.newValue ?? 45),
          mode: 'ONLINE',
          locationOrMeetingUrl: 'https://meet.google.com/hirex-agent-slot',
          note: 'Scheduled via HireX Recruiter AI Agent after explicit recruiter confirmation.',
          status: 'SCHEDULED',
          version: 1,
          createdAt: ts,
          updatedAt: ts,
          meetingProvider: 'GOOGLE_MEET',
          meetingSyncStatus: 'READY',
        };
        if (app.status !== 'INTERVIEW') {
          app.timeline.push({
            eventId: nextId('evt'),
            actorId: state.recruiterUser.userId,
            companyId: state.company.companyId,
            fromStatus: app.status,
            toStatus: 'INTERVIEW',
            occurredAt: ts,
            reason: 'Confirmed AI Agent interview scheduling preview',
            requestId: nextId('req'),
          });
          app.status = 'INTERVIEW';
        }
        app.version += 1;
        app.updatedAt = ts;
      }

      run.status = 'COMPLETED';
      run.confirmationStatus = 'NOT_REQUIRED';
      run.version += 1;
      run.updatedAt = ts;
      run.steps.push({
        sequence: run.steps.length + 1,
        type: 'EXECUTION',
        tool: 'schedule_interview',
        status: 'COMPLETED',
        inputSummary: `Confirmed preview ${run.preview?.confirmationId ?? ''}`,
        outputSummary: `Executed authorized interview creation for ${app?.candidate.fullName ?? targetId}`,
        errorCode: null,
        durationMs: 74,
        createdAt: ts,
      });
      run.result = {
        operation: 'SCHEDULE_INTERVIEW',
        targetType: 'APPLICATION',
        targetId,
        previousVersion: prevVersion,
        newVersion: app?.version ?? prevVersion + 1,
        completedAt: ts,
        appliedChanges: run.preview?.changes ?? [],
        queryResult: null,
      };
      run.message = `Interview confirmed and scheduled for ${app?.candidate.fullName ?? 'the candidate'}. The application pipeline and Google Meet link have been updated.`;
      const convSummary = state.agentConversations.find(c => c.conversationId === run.conversationId);
      if (convSummary) {
        convSummary.lastMessage = run.message;
        convSummary.updatedAt = ts;
      }
      return jsonResponse({data: run});
    }
  }

  {
    const params = matchRoute(pathname, '/agent/runs/:runId/cancel');
    if (params && method === 'POST') {
      const run = state.agentRunsById[params.runId];
      if (!run) return errorResponse(404, 'AGENT_RUN_NOT_FOUND', 'Agent run not found.');
      const ts = nowIso();
      run.status = 'CANCELLED';
      run.confirmationStatus = 'NOT_REQUIRED';
      run.version += 1;
      run.updatedAt = ts;
      run.message = 'Action cancelled before execution. No records were modified.';
      return jsonResponse({data: run});
    }
  }

  {
    const params = matchRoute(pathname, '/agent/runs/:runId/ranked-candidates/:candidateId/conversation');
    if (params && method === 'POST') {
      const existing = state.conversations.find(c => c.participant.userId === params.candidateId);
      if (existing) {
        return jsonResponse({data: {conversationId: existing.conversationId}});
      }
      const app = state.applications.find(a => a.candidate.candidateId === params.candidateId);
      const ts = nowIso();
      const convId = nextId('conv');
      const participant = {
        userId: params.candidateId,
        fullName: app?.candidate.fullName ?? 'Candidate',
        avatarUrl: app?.candidate.avatarUrl ?? null,
        title: app?.candidate.headline ?? 'Software Engineer',
        company: null,
        online: true,
      };
      const intro: Message = {
        messageId: nextId('msg'),
        conversationId: convId,
        body: 'Outreach conversation initiated from HireX Recruiter AI Agent.',
        senderType: 'SYSTEM',
        sentAt: ts,
        clientMessageId: null,
        deliveryStatus: 'DELIVERED',
        attachment: null,
      };
      state.conversations.unshift({
        conversationId: convId,
        conversationType: 'RECRUITER_OUTREACH',
        applicationId: app?.applicationId ?? null,
        jobId: app?.jobId ?? state.jobs[0].jobId,
        createdAt: ts,
        updatedAt: ts,
        participant,
        lastMessage: intro,
        unreadCount: 0,
        jobTitle: app?.jobTitle ?? state.jobs[0].title,
      });
      state.conversationDetails[convId] = {
        conversationId: convId,
        conversationType: 'RECRUITER_OUTREACH',
        applicationId: app?.applicationId ?? null,
        jobId: app?.jobId ?? state.jobs[0].jobId,
        createdAt: ts,
        updatedAt: ts,
        participant,
        context: null,
      };
      state.messagesByConversation[convId] = [intro];
      return jsonResponse({data: {conversationId: convId}}, 201);
    }
  }

  {
    const params = matchRoute(pathname, '/agent/runs/:runId');
    if (params && method === 'GET') {
      const run = state.agentRunsById[params.runId];
      if (!run) return errorResponse(404, 'AGENT_RUN_NOT_FOUND', 'Agent run not found.');
      return jsonResponse({data: run});
    }
  }

  // ---------- COMMUNITY ----------
  if (pathname === '/community/posts' && method === 'GET') {
    let items = [...state.communityPosts];
    const q = query.get('q')?.trim().toLowerCase();
    const category = query.get('category');
    if (q) {
      items = items.filter(p =>
        p.body.toLowerCase().includes(q) || p.author.fullName.toLowerCase().includes(q),
      );
    }
    if (category) items = items.filter(p => p.category === category);
    return jsonResponse(paginate(items, Number(query.get('page') ?? 1), Number(query.get('pageSize') ?? 20)));
  }

  if (pathname === '/community/posts' && method === 'POST') {
    let bodyText = '';
    let category: CommunityCategory = 'GENERAL';
    const images: NonNullable<CommunityPost['images']> = [];
    if (init?.body instanceof FormData) {
      bodyText = String(init.body.get('body') ?? '').trim();
      const rawCat = String(init.body.get('category') ?? 'GENERAL') as CommunityCategory;
      category = rawCat;
      for (const file of init.body.getAll('images')) {
        if (file instanceof File) {
          images.push({
            imageId: nextId('img'),
            url: URL.createObjectURL(file),
            contentType: file.type || 'image/png',
            sizeBytes: file.size || 1024,
          });
        }
      }
    } else {
      const parsed = readJsonBody<{body?: string; category?: CommunityCategory}>(init);
      bodyText = (parsed.body ?? '').trim();
      category = parsed.category ?? 'GENERAL';
    }
    const ts = nowIso();
    const post: CommunityPost = {
      id: nextId('post'),
      author: {
        userId: state.recruiterProfile.userId,
        fullName: state.recruiterProfile.fullName,
        avatarUrl: state.recruiterProfile.avatarUrl,
        role: 'RECRUITER',
        companyName: state.company.name,
      },
      body: bodyText,
      category,
      images,
      likeCount: 0,
      commentCount: 0,
      likedByCurrentUser: false,
      createdAt: ts,
      updatedAt: ts,
    };
    state.communityPosts.unshift(post);
    state.communityComments[post.id] = [];
    return jsonResponse({data: post}, 201);
  }

  {
    const params = matchRoute(pathname, '/community/posts/:postId/like');
    if (params && (method === 'PUT' || method === 'DELETE')) {
      const post = state.communityPosts.find(p => p.id === params.postId);
      if (!post) return errorResponse(404, 'POST_NOT_FOUND', 'Post not found.');
      const wantLiked = method === 'PUT';
      if (post.likedByCurrentUser !== wantLiked) {
        post.likedByCurrentUser = wantLiked;
        post.likeCount = Math.max(0, post.likeCount + (wantLiked ? 1 : -1));
      }
      return jsonResponse({
        data: {
          postId: post.id,
          likeCount: post.likeCount,
          likedByCurrentUser: post.likedByCurrentUser,
        },
      });
    }
  }

  {
    const params = matchRoute(pathname, '/community/posts/:postId/comments');
    if (params) {
      const post = state.communityPosts.find(p => p.id === params.postId);
      if (!post) return errorResponse(404, 'POST_NOT_FOUND', 'Post not found.');
      if (method === 'GET') {
        const list = state.communityComments[post.id] ?? [];
        return jsonResponse(paginate(list, Number(query.get('page') ?? 1), Number(query.get('pageSize') ?? 20)));
      }
      if (method === 'POST') {
        const body = readJsonBody<{body: string}>(init);
        const ts = nowIso();
        const comment: CommunityComment = {
          id: nextId('cmt'),
          postId: post.id,
          author: {
            userId: state.recruiterProfile.userId,
            fullName: state.recruiterProfile.fullName,
            avatarUrl: state.recruiterProfile.avatarUrl,
            role: 'RECRUITER',
            companyName: state.company.name,
          },
          body: body.body,
          createdAt: ts,
          updatedAt: ts,
        };
        state.communityComments[post.id] = [...(state.communityComments[post.id] ?? []), comment];
        post.commentCount = state.communityComments[post.id].length;
        return jsonResponse({data: {comment, commentCount: post.commentCount}}, 201);
      }
    }
  }

  {
    const params = matchRoute(pathname, '/community/posts/:postId/direct-conversation');
    if (params && method === 'POST') {
      const post = state.communityPosts.find(p => p.id === params.postId);
      if (!post) return errorResponse(404, 'POST_NOT_FOUND', 'Post not found.');
      const existing = Object.values(state.communityDirectConversations).find(
        c => c.participant.userId === post.author.userId,
      );
      if (existing) return jsonResponse({data: existing});
      const ts = nowIso();
      const conv: CommunityDirectConversation = {
        conversationId: nextId('dm'),
        participant: post.author,
        createdAt: ts,
        updatedAt: ts,
      };
      state.communityDirectConversations[conv.conversationId] = conv;
      state.communityDirectMessages[conv.conversationId] = [];
      return jsonResponse({data: conv}, 201);
    }
  }

  {
    const params = matchRoute(pathname, '/community/posts/:postId');
    if (params && method === 'GET') {
      const post = state.communityPosts.find(p => p.id === params.postId);
      if (!post) return errorResponse(404, 'POST_NOT_FOUND', 'Post not found.');
      return jsonResponse({data: post});
    }
  }

  {
    const params = matchRoute(pathname, '/community/direct-conversations/:id/messages');
    if (params) {
      const list = state.communityDirectMessages[params.id] ?? [];
      if (method === 'GET') {
        return jsonResponse(paginate(list, Number(query.get('page') ?? 1), Number(query.get('pageSize') ?? 100)));
      }
      if (method === 'POST') {
        const body = readJsonBody<{body: string}>(init);
        const msg: CommunityDirectMessage = {
          messageId: nextId('dmsg'),
          conversationId: params.id,
          senderId: state.recruiterProfile.userId,
          body: body.body,
          sentAt: nowIso(),
        };
        state.communityDirectMessages[params.id] = [...list, msg];
        return jsonResponse({data: msg}, 201);
      }
    }
  }

  {
    const params = matchRoute(pathname, '/community/direct-conversations/:id');
    if (params && method === 'GET') {
      const conv = state.communityDirectConversations[params.id];
      if (!conv) return errorResponse(404, 'CONVERSATION_NOT_FOUND', 'Direct conversation not found.');
      return jsonResponse({data: conv});
    }
  }

  // ---------- ADMIN PORTAL ----------
  if (pathname === '/admin/me' && method === 'GET') {
    const me = state.adminUsers.find(u => u.userId === state.adminAccount.userId) ?? state.adminUsers[0];
    return jsonResponse({data: me});
  }

  if (pathname === '/admin/users' && method === 'GET') {
    let items: AdminUser[] = [...state.adminUsers];
    const q = query.get('q')?.trim().toLowerCase();
    const role = query.get('role');
    const status = query.get('status');
    const adminAccess = query.get('adminAccess');
    if (q) {
      items = items.filter(u =>
        u.fullName.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.company?.name.toLowerCase().includes(q) ?? false),
      );
    }
    if (role) items = items.filter(u => u.role === role);
    if (status) items = items.filter(u => u.status === status);
    if (adminAccess === 'true') items = items.filter(u => u.adminAccess);
    if (adminAccess === 'false') items = items.filter(u => !u.adminAccess);
    return jsonResponse(paginate(items, Number(query.get('page') ?? 1), Number(query.get('pageSize') ?? 20)));
  }

  {
    const params = matchRoute(pathname, '/admin/users/:userId/status');
    if (params && method === 'POST') {
      const user = state.adminUsers.find(u => u.userId === params.userId);
      if (!user) return errorResponse(404, 'USER_NOT_FOUND', 'User not found.');
      const body = readJsonBody<{status: UserStatus; reason: string}>(init);
      const prev = user.status;
      user.status = body.status;
      user.version += 1;
      user.updatedAt = nowIso();
      appendAdminAudit('USER_STATUS_CHANGED', 'USER', user.userId, prev, user.status, body.reason || 'Demo admin update');
      return jsonResponse({data: user});
    }
  }

  {
    const params = matchRoute(pathname, '/admin/users/:userId/admin-access');
    if (params && method === 'POST') {
      const user = state.adminUsers.find(u => u.userId === params.userId);
      if (!user) return errorResponse(404, 'USER_NOT_FOUND', 'User not found.');
      const body = readJsonBody<{enabled: boolean; reason: string}>(init);
      const prev = String(user.adminAccess);
      user.adminAccess = body.enabled;
      user.version += 1;
      user.updatedAt = nowIso();
      appendAdminAudit('ADMIN_ACCESS_CHANGED', 'USER', user.userId, prev, String(user.adminAccess), body.reason || 'Demo admin update');
      return jsonResponse({data: user});
    }
  }

  {
    const params = matchRoute(pathname, '/admin/users/:userId');
    if (params && method === 'GET') {
      const user = state.adminUsers.find(u => u.userId === params.userId);
      if (!user) return errorResponse(404, 'USER_NOT_FOUND', 'User not found.');
      return jsonResponse({data: user});
    }
  }

  if (pathname === '/admin/company-reviews' && method === 'GET') {
    let items: CompanyReview[] = [...state.companyReviews];
    const q = query.get('q')?.trim().toLowerCase();
    const status = query.get('status');
    if (q) {
      items = items.filter(c =>
        c.name.toLowerCase().includes(q) ||
        (c.location?.toLowerCase().includes(q) ?? false) ||
        c.createdByName.toLowerCase().includes(q),
      );
    }
    if (status) items = items.filter(c => c.verificationStatus === status);
    return jsonResponse(paginate(items, Number(query.get('page') ?? 1), Number(query.get('pageSize') ?? 20)));
  }

  {
    const params = matchRoute(pathname, '/admin/company-reviews/:companyId');
    if (params && method === 'GET') {
      const comp = state.companyReviews.find(c => c.companyId === params.companyId);
      if (!comp) return errorResponse(404, 'COMPANY_NOT_FOUND', 'Company not found.');
      return jsonResponse({data: comp});
    }
  }

  {
    const params = matchRoute(pathname, '/admin/companies/:companyId/approve');
    if (params && method === 'POST') {
      const comp = state.companyReviews.find(c => c.companyId === params.companyId);
      if (!comp) return errorResponse(404, 'COMPANY_NOT_FOUND', 'Company not found.');
      const body = readJsonBody<{reason: string}>(init);
      const prev = comp.verificationStatus;
      comp.verificationStatus = 'APPROVED';
      comp.version += 1;
      comp.updatedAt = nowIso();
      appendAdminAudit('COMPANY_APPROVED', 'COMPANY', comp.companyId, prev, 'APPROVED', body.reason || 'Approved in demo');
      return jsonResponse({data: comp});
    }
  }

  {
    const params = matchRoute(pathname, '/admin/companies/:companyId/reject');
    if (params && method === 'POST') {
      const comp = state.companyReviews.find(c => c.companyId === params.companyId);
      if (!comp) return errorResponse(404, 'COMPANY_NOT_FOUND', 'Company not found.');
      const body = readJsonBody<{reason: string}>(init);
      const prev = comp.verificationStatus;
      comp.verificationStatus = 'REJECTED';
      comp.version += 1;
      comp.updatedAt = nowIso();
      appendAdminAudit('COMPANY_REJECTED', 'COMPANY', comp.companyId, prev, 'REJECTED', body.reason || 'Rejected in demo');
      return jsonResponse({data: comp});
    }
  }

  {
    const params = matchRoute(pathname, '/admin/companies/:companyId');
    if (params && method === 'PATCH') {
      const comp = state.companyReviews.find(c => c.companyId === params.companyId);
      if (!comp) return errorResponse(404, 'COMPANY_NOT_FOUND', 'Company not found.');
      const body = readJsonBody<UpdateAdminCompanyInput>(init);
      const prevName = comp.name;
      Object.assign(comp, {
        name: body.name,
        logoUrl: body.logoUrl,
        website: body.website,
        stage: body.stage,
        employeeRange: body.employeeRange,
        location: body.location,
        description: body.description,
        version: comp.version + 1,
        updatedAt: nowIso(),
      });
      appendAdminAudit('COMPANY_UPDATED', 'COMPANY', comp.companyId, prevName, comp.name, body.reason || 'Updated company details');
      return jsonResponse({data: comp});
    }
  }

  if (pathname === '/admin/audit-events' && method === 'GET') {
    let items = [...state.adminAuditEvents];
    const actorId = query.get('actorId')?.trim();
    const action = query.get('action')?.trim();
    const targetType = query.get('targetType')?.trim();
    if (actorId) items = items.filter(e => e.actorId === actorId);
    if (action) items = items.filter(e => e.action.toLowerCase().includes(action.toLowerCase()));
    if (targetType) items = items.filter(e => e.targetType === targetType);
    return jsonResponse(paginate(items, Number(query.get('page') ?? 1), Number(query.get('pageSize') ?? 20)));
  }

  return errorResponse(404, 'NOT_FOUND', `Demo route not implemented: ${method} ${pathname}`);
}
