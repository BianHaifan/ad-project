import {authSession} from '../api/authSession';
import {API_BASE_URL} from '../api/contract';
import {DEMO_SIGNED_OUT_KEY, isDemoMode} from './config';
import {getDemoState, handleDemoRequest} from './demoServer';

let installed = false;

export function seedDemoRecruiterSession(): void {
  const state = getDemoState();
  const now = Date.now();
  try {
    window.sessionStorage.removeItem(DEMO_SIGNED_OUT_KEY);
  } catch {
    // ignore
  }
  authSession.save({
    accessToken: `demo-access-recruiter-${now}`,
    refreshToken: `demo-refresh-recruiter-${now}`,
    accessTokenExpiresAt: now + 7200 * 1000,
    refreshTokenExpiresAt: now + 2592000 * 1000,
    remember: false,
    user: {
      userId: state.recruiterProfile.userId,
      role: 'RECRUITER',
      fullName: state.recruiterProfile.fullName,
      email: state.recruiterProfile.email,
      avatarUrl: state.recruiterProfile.avatarUrl,
      permissions: [],
      company: {companyId: state.company.companyId, name: state.company.name},
      createdAt: state.recruiterProfile.createdAt,
      updatedAt: state.recruiterProfile.updatedAt,
    },
  });
}

export function seedDemoAdminSession(): void {
  const state = getDemoState();
  const now = Date.now();
  try {
    window.sessionStorage.removeItem(DEMO_SIGNED_OUT_KEY);
  } catch {
    // ignore
  }
  authSession.save({
    accessToken: `demo-access-admin-${now}`,
    refreshToken: `demo-refresh-admin-${now}`,
    accessTokenExpiresAt: now + 7200 * 1000,
    refreshTokenExpiresAt: now + 2592000 * 1000,
    remember: false,
    user: state.adminAccount,
  });
}

export function installDemoRuntime(): void {
  if (!isDemoMode() || installed) return;
  installed = true;

  const nativeFetch = globalThis.fetch.bind(globalThis);
  const apiPrefix = API_BASE_URL.replace(/\/$/, '');

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;

    const isApiRequest = urlStr.startsWith(apiPrefix) ||
      urlStr.startsWith(`${window.location.origin}${apiPrefix}`);

    if (isApiRequest) {
      return handleDemoRequest(urlStr, init);
    }
    return nativeFetch(input, init);
  };

  // Auto-sign into the Recruiter Demo Workspace on first visit unless user explicitly signed out.
  const signedOut = (() => {
    try {
      return window.sessionStorage.getItem(DEMO_SIGNED_OUT_KEY) === 'true';
    } catch {
      return false;
    }
  })();

  if (!authSession.getSnapshot() && !signedOut) {
    seedDemoRecruiterSession();
  }
}

installDemoRuntime();
