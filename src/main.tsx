import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { i18n } from './i18n';
import './index.css';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  info: React.ErrorInfo | null;
}

class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null, info: null };
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("ErrorBoundary caught an error:", error, info);
    this.setState({ info });
  }

  render() {
    if (this.state.hasError) {
      return (
        <div style={{ padding: '20px', backgroundColor: '#fee2e2', color: '#991b1b', fontFamily: 'monospace' }}>
          <h2>{i18n.t('finalUi.fatal.title')}</h2>
          <details style={{ whiteSpace: 'pre-wrap' }}>
            <summary>{i18n.t('finalUi.fatal.details')}</summary>
            {this.state.error?.toString()}
            <br />
            {this.state.info?.componentStack}
          </details>
          <button onClick={() => window.location.reload()} style={{marginTop: 10, padding: 8}}>{i18n.t('finalUi.fatal.reload')}</button>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary><App /></ErrorBoundary>
  </React.StrictMode>,
);
