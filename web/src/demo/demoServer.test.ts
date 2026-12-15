import {beforeEach, describe, expect, it} from 'vitest';
import {AdminClient} from '../api/adminClient';
import {AgentHttpClient} from '../api/agentHttpClient';
import {ApplicationHttpClient} from '../api/applicationHttpClient';
import {AuthClient} from '../api/authClient';
import {AuthSessionStore} from '../api/authSession';
import {CommunityHttpClient} from '../api/communityHttpClient';
import {ConversationHttpClient} from '../api/conversationHttpClient';
import {DashboardHttpClient} from '../api/dashboardHttpClient';
import {GoogleOAuthHttpClient} from '../api/googleOAuthHttpClient';
import {JobHttpClient} from '../api/jobHttpClient';
import {RecruiterProfileHttpClient} from '../api/recruiterProfileHttpClient';
import {DEMO_ADMIN_EMAIL, DEMO_PASSWORD, DEMO_RECRUITER_EMAIL} from './config';
import {handleDemoRequest, resetDemoState} from './demoServer';

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, value); }
}

function createDemoAuthClient() {
  const sessions = new AuthSessionStore(new MemoryStorage(), new MemoryStorage());
  const demoFetch: typeof fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    return handleDemoRequest(url, init);
  };
  return new AuthClient(sessions, demoFetch, '/api/v1');
}

describe('demoServer contract verification', () => {
  beforeEach(() => {
    resetDemoState();
  });

  it('satisfies all recruiter, ML ranking, AI Agent, messaging, and community client parsers', async () => {
    const auth = createDemoAuthClient();
    const user = await auth.signIn({email: DEMO_RECRUITER_EMAIL, password: DEMO_PASSWORD, remember: false});
    expect(user.role).toBe('RECRUITER');

    const dashboard = await new DashboardHttpClient(auth).getDashboard();
    expect(dashboard.metrics.activeJobs).toBeGreaterThan(0);
    expect(dashboard.recentApplications.length).toBeGreaterThan(0);

    const profileClient = new RecruiterProfileHttpClient(auth);
    const profile = await profileClient.getProfile();
    expect(profile.company.name).toBe('Moonshot AI');

    const google = await new GoogleOAuthHttpClient(auth).getConnection();
    expect(google.connected).toBe(true);

    const jobClient = new JobHttpClient(auth);
    const jobs = await jobClient.listJobs();
    expect(jobs.data.length).toBeGreaterThan(0);

    const appClient = new ApplicationHttpClient(auth);
    const apps = await appClient.listApplications();
    expect(apps.meta.total).toBeGreaterThan(0);

    const ranked = await appClient.listApplicantRecommendations('job_001');
    expect(ranked.meta.source).toBe('MODEL');
    expect(ranked.data[0].rank).toBe(1);

    const appDetail = await appClient.getApplication('app_001');
    expect(appDetail.matchAnalysis?.score).toBe(95);

    const agentClient = new AgentHttpClient(auth);
    const agentConvs = await agentClient.listConversations();
    expect(agentConvs.length).toBe(1);
    const agentConv = await agentClient.getConversation(agentConvs[0].conversationId);
    expect(agentConv.runs.length).toBe(2);

    const pendingRun = agentConv.runs[1];
    expect(pendingRun.status).toBe('AWAITING_CONFIRMATION');
    const confirmed = await agentClient.confirmRun({
      runId: pendingRun.runId,
      confirmationId: pendingRun.preview!.confirmationId,
      expectedRunVersion: pendingRun.version,
      idempotencyKey: 'idem-demo-1',
    });
    expect(confirmed.status).toBe('COMPLETED');

    const updatedApp = await appClient.getApplication('app_001');
    expect(updatedApp.status).toBe('INTERVIEW');
    expect(updatedApp.interview?.meetingProvider).toBe('GOOGLE_MEET');

    const newRun = await agentClient.createRun({instruction: 'Screen candidates for ML Recommendation Engineer'});
    expect(newRun.status).toBe('COMPLETED');
    expect(newRun.screening?.ranked.length).toBeGreaterThan(0);

    const convClient = new ConversationHttpClient(auth);
    const convs = await convClient.listConversations();
    expect(convs.data.length).toBeGreaterThan(0);
    const sent = await convClient.sendMessage(convs.data[0].conversationId, 'Looking forward to meeting you!');
    expect(sent.body).toBe('Looking forward to meeting you!');

    const communityClient = new CommunityHttpClient(auth);
    const posts = await communityClient.listPosts();
    expect(posts.data.length).toBeGreaterThan(0);
    const commentRes = await communityClient.createComment(posts.data[0].id, 'Great post!');
    expect(commentRes.comment.body).toBe('Great post!');
  });

  it('satisfies all admin portal client parsers and records audit events', async () => {
    const auth = createDemoAuthClient();
    const admin = await auth.signInAdmin({email: DEMO_ADMIN_EMAIL, password: DEMO_PASSWORD, remember: false});
    expect(admin.permissions).toContain('PLATFORM_ADMIN');

    const adminClient = new AdminClient(auth);
    const me = await adminClient.me();
    expect(me.adminAccess).toBe(true);

    const users = await adminClient.listUsers();
    expect(users.data.length).toBeGreaterThan(0);

    const companies = await adminClient.listCompanies({status: 'PENDING'});
    expect(companies.data.length).toBeGreaterThan(0);

    const approved = await adminClient.reviewCompany(companies.data[0], 'APPROVE', 'Verified ACRA registration');
    expect(approved.verificationStatus).toBe('APPROVED');

    const audits = await adminClient.listAuditEvents();
    expect(audits.data[0].action).toBe('COMPANY_APPROVED');
  });
});
