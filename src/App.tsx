import { useEffect } from 'react';
import { useStore, type PageKey } from './state/store';
import { ToastHost } from './components/Toast';
import { CopybookPage } from './pages/CopybookPage';
import { SettingsPage } from './pages/SettingsPage';
import { WritingPage } from './pages/WritingPage';
import { ReplayPage } from './pages/ReplayPage';
import { ComparePage } from './pages/ComparePage';
import { PortfolioPage } from './pages/PortfolioPage';

const NAV: Array<{ key: PageKey; label: string }> = [
  { key: 'copybook', label: '字帖' },
  { key: 'settings', label: '笔墨纸' },
  { key: 'writing', label: '书写' },
  { key: 'replay', label: '笔画回放' },
  { key: 'compare', label: '比对评分' },
  { key: 'portfolio', label: '作品集' },
];

export function App(): JSX.Element {
  const page = useStore((s) => s.page);
  const setPage = useStore((s) => s.setPage);
  const loadCopybooks = useStore((s) => s.loadCopybooks);
  const refreshWorks = useStore((s) => s.refreshWorks);
  const latencyMs = useStore((s) => s.latencyMs);
  const determinismOk = useStore((s) => s.determinismOk);

  useEffect(() => {
    void loadCopybooks();
    void refreshWorks();
  }, [loadCopybooks, refreshWorks]);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">墨痕</div>
        {NAV.map((n) => (
          <button key={n.key} className={`nav-btn ${page === n.key ? 'active' : ''}`} onClick={() => setPage(n.key)}>
            {n.label}
          </button>
        ))}
        <div className="hud">
          <span>
            书写延迟 <b>{latencyMs.toFixed(1)}ms</b>
          </span>
          <span>
            像素一致性{' '}
            {determinismOk === null ? (
              <b>未测</b>
            ) : determinismOk ? (
              <b className="ok">通过</b>
            ) : (
              <b className="bad">失败</b>
            )}
          </span>
        </div>
      </header>
      <main className="page">
        {page === 'copybook' && <CopybookPage />}
        {page === 'settings' && <SettingsPage />}
        {page === 'writing' && <WritingPage />}
        {page === 'replay' && <ReplayPage />}
        {page === 'compare' && <ComparePage />}
        {page === 'portfolio' && <PortfolioPage />}
      </main>
      <ToastHost />
    </div>
  );
}
