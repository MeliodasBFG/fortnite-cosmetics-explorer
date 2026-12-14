import React from 'react';
import { CheckCircle2, AlertTriangle, Info, XCircle, X } from 'lucide-react';
import type { ToastMessage } from '../types/cosmetics';

interface ToastContainerProps {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
}

export const ToastContainer: React.FC<ToastContainerProps> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) return null;

  return (
    <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2.5 max-w-md w-full pointer-events-none">
      {toasts.map((toast) => {
        const styleMap = {
          success: {
            border: 'border-emerald-500/40 bg-emerald-950/90',
            icon: <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />,
          },
          warning: {
            border: 'border-amber-500/40 bg-amber-950/90',
            icon: <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0" />,
          },
          error: {
            border: 'border-rose-500/40 bg-rose-950/90',
            icon: <XCircle className="w-5 h-5 text-rose-400 shrink-0" />,
          },
          info: {
            border: 'border-cyan-500/40 bg-slate-900/95',
            icon: <Info className="w-5 h-5 text-cyan-400 shrink-0" />,
          },
        }[toast.variant];

        return (
          <div
            key={toast.id}
            className={`pointer-events-auto flex items-start gap-3 px-4 py-3 rounded-xl border backdrop-blur-md shadow-2xl ${styleMap.border}`}
          >
            <div className="mt-0.5">{styleMap.icon}</div>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold text-white">{toast.title}</div>
              {toast.description && (
                <div className="text-xs text-slate-300 mt-0.5 leading-relaxed">
                  {toast.description}
                </div>
              )}
            </div>
            <button
              onClick={() => onDismiss(toast.id)}
              className="text-slate-400 hover:text-white transition-colors p-0.5 cursor-pointer"
              aria-label="Cerrar notificación"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
