import {useQueryClient} from '@tanstack/react-query';
import {Outlet, useLocation, useNavigate} from 'react-router-dom';
import {isDemoMode} from '../demo/config';
import {seedDemoAdminSession, seedDemoRecruiterSession} from '../demo/bootstrap';
import {resetDemoState} from '../demo/demoServer';

export function DemoLayout() {
  if (!isDemoMode()) return <Outlet/>;
  return <>
    <DemoBanner/>
    <Outlet/>
  </>;
}

function DemoBanner() {
  const nav = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const inAdmin = location.pathname.startsWith('/admin');
  const inAgent = location.pathname.startsWith('/recruiter/agent');

  const switchToRecruiter = (target = '/recruiter/dashboard') => {
    seedDemoRecruiterSession();
    void queryClient.invalidateQueries();
    nav(target);
  };

  const switchToAdmin = () => {
    seedDemoAdminSession();
    void queryClient.invalidateQueries();
    nav('/admin/users');
  };

  const handleReset = () => {
    resetDemoState();
    if (inAdmin) {
      seedDemoAdminSession();
    } else {
      seedDemoRecruiterSession();
    }
    queryClient.clear();
    nav(inAdmin ? '/admin/users' : '/recruiter/dashboard');
  };

  return <div className="demo-banner" role="region" aria-label="Interactive demo controls">
    <div className="demo-banner-info">
      <span className="demo-pill">INTERACTIVE DEMO</span>
      <span>HireX Web Showcase</span>
    </div>
    <div className="demo-banner-actions">
      <button type="button" className={`demo-btn${!inAdmin && !inAgent ? ' active' : ''}`}
        onClick={() => switchToRecruiter('/recruiter/dashboard')}>Recruiter Portal</button>
      <button type="button" className={`demo-btn${inAgent ? ' active' : ''}`}
        onClick={() => switchToRecruiter('/recruiter/agent?conversation=agent_conv_001')}>AI Agent Demo</button>
      <button type="button" className={`demo-btn${inAdmin ? ' active' : ''}`}
        onClick={switchToAdmin}>Admin Console</button>
      <button type="button" className="demo-btn subtle" onClick={handleReset}>Reset Data</button>
    </div>
  </div>;
}
