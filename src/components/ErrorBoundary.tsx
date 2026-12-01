import React from 'react';

interface State {
  error: Error | null;
}

/** 顶层错误边界：WebGL 初始化等致命错误时给出可恢复提示，而不是整页白屏 */
export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('应用渲染错误', error, info);
  }

  render(): React.ReactNode {
    if (this.state.error) {
      return (
        <div style={{ padding: 40, maxWidth: 560, margin: '60px auto', fontFamily: 'sans-serif' }}>
          <h2 style={{ color: '#9a3b2e' }}>页面渲染遇到问题</h2>
          <p style={{ color: '#5c554b' }}>{this.state.error.message}</p>
          <button
            className="btn primary"
            onClick={() => {
              this.setState({ error: null });
              window.location.reload();
            }}
          >
            刷新页面
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
