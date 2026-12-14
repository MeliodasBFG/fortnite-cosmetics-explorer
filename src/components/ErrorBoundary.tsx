import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  fullScreen?: boolean;
  label?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const message =
      error instanceof Error
        ? `${error.name}: ${error.message}`
        : String(error || 'Error inesperado de renderizado');
    return { hasError: true, message };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.error('[ErrorBoundary]', this.props.label ?? 'App', error, info.componentStack);
  }

  private handleReset = () => {
    this.setState({ hasError: false, message: '' });
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    if (this.props.fullScreen) {
      return (
        <div className="h-screen w-screen bg-[#070a12] text-slate-100 flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-2xl bg-slate-900/95 border border-rose-500/40 p-6 shadow-2xl space-y-4 text-center">
            <AlertTriangle className="w-10 h-10 text-rose-400 mx-auto" />
            <h1 className="text-lg font-black text-white">
              Se detectó un error en la interfaz
            </h1>
            <p className="text-xs text-slate-300 leading-relaxed">
              La aplicación capturó un fallo inesperado para evitar quedarse en blanco. Puedes
              recuperar la sesión inmediatamente sin perder tus datos.
            </p>
            {this.state.message && (
              <pre className="text-[11px] text-rose-200 bg-slate-950 border border-slate-800 rounded-xl p-3 text-left overflow-x-auto whitespace-pre-wrap break-words max-h-32">
                {this.state.message}
              </pre>
            )}
            <div className="flex items-center justify-center gap-2 pt-1">
              <button
                onClick={this.handleReset}
                className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-black flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reintentar vista</span>
              </button>
              <button
                onClick={() => window.location.reload()}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-bold cursor-pointer"
              >
                Recargar aplicación
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="w-full h-full min-h-[280px] rounded-2xl bg-slate-950/95 border border-rose-500/40 flex flex-col items-center justify-center p-6 text-center gap-3">
        <AlertTriangle className="w-8 h-8 text-rose-400" />
        <div className="text-xs font-bold text-white">
          Error en {this.props.label || 'el visor 3D'}
        </div>
        {this.state.message && (
          <p className="text-[11px] text-rose-200/90 max-w-sm break-words">{this.state.message}</p>
        )}
        <button
          onClick={this.handleReset}
          className="px-3.5 py-1.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Restaurar visor</span>
        </button>
      </div>
    );
  }
}
