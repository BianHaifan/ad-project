interface DemoEnv {
  VITE_DEMO_MODE?: string;
  VITE_HASH_ROUTER?: string;
}

function readEnv(): DemoEnv {
  return (import.meta as ImportMeta & {env?: DemoEnv}).env ?? {};
}

export function isDemoMode(): boolean {
  return readEnv().VITE_DEMO_MODE === 'true';
}

export function isHashRouterEnabled(): boolean {
  const env = readEnv();
  return env.VITE_HASH_ROUTER === 'true' || env.VITE_DEMO_MODE === 'true';
}

export const DEMO_RECRUITER_EMAIL = 'mia@moonshot.ai';
export const DEMO_ADMIN_EMAIL = 'admin@hirex.ai';
export const DEMO_PASSWORD = 'demo-password-2026';
export const DEMO_SIGNED_OUT_KEY = 'hirex_demo_signed_out_v1';
