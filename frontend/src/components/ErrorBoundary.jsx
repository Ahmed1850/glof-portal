import React from 'react';

export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected rendering error',
    };
  }

  componentDidCatch(error, info) {
    if (typeof this.props.onError === 'function') {
      try {
        this.props.onError(error, info);
      } catch {
        // never throw from error handler
      }
    }
  }

  componentDidUpdate(prevProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  handleReset = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    if (this.props.silentFallback) {
      return null;
    }

    const label = this.props.label || 'Module';
    return (
      <div
        role="alert"
        style={{
          padding: '22px 24px',
          borderRadius: 16,
          background: 'rgba(12, 24, 42, 0.92)',
          border: '1px solid rgba(0, 136, 255, 0.35)',
          color: '#eaf4f8',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          maxWidth: 680,
          margin: '16px auto',
        }}
      >
        <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: '0.12em', color: '#38bdf8', textTransform: 'uppercase' }}>
          Isolated Recovery Guard
        </div>
        <div style={{ fontSize: 16, fontWeight: 800 }}>
          {label} encountered a temporary issue
        </div>
        <div style={{ fontSize: 12.5, color: '#94a3b8', lineHeight: 1.5 }}>
          The rest of GLOF-EYE remains unaffected. ({this.state.errorMessage})
        </div>
        <div>
          <button
            type="button"
            onClick={this.handleReset}
            style={{
              padding: '8px 14px',
              borderRadius: 10,
              border: 'none',
              background: '#0088FF',
              color: '#ffffff',
              fontWeight: 700,
              fontSize: 12.5,
              cursor: 'pointer',
            }}
          >
            Reload {label}
          </button>
        </div>
      </div>
    );
  }
}
