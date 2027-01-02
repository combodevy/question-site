import React from 'react';
import { CheckCircle2, AlertTriangle, Info, XCircle, X } from 'lucide-react';
import { useUiStore, type ToastItem } from '@/store/useUiStore';

const STYLE_MAP: Record<ToastItem['tone'], string> = {
  info: 'border-line bg-surface text-ink',
  success: 'border-emerald-500/30 bg-surface text-emerald-700 dark:text-emerald-300',
  warning: 'border-amber-500/30 bg-surface text-amber-700 dark:text-amber-300',
  error: 'border-red-500/30 bg-surface text-red-700 dark:text-red-300',
};

const ICON_MAP: Record<ToastItem['tone'], React.ReactNode> = {
  info: <Info className="w-4 h-4 text-accent flex-shrink-0" />,
  success: <CheckCircle2 className="w-4 h-4 text-emerald-500 flex-shrink-0" />,
  warning: <AlertTriangle className="w-4 h-4 text-amber-500 flex-shrink-0" />,
  error: <XCircle className="w-4 h-4 text-red-500 flex-shrink-0" />,
};

export const ToastHost: React.FC = () => {
  const { toasts, dismissToast } = useUiStore();
  if (!toasts.length) return null;

  return (
    <div className="fixed top-[calc(3.5rem+env(safe-area-inset-top))] md:top-4 right-4 z-[90] flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)] pointer-events-none">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className={`pointer-events-auto flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border shadow-lg text-xs font-medium leading-relaxed ${
            t.leaving ? 'anim-toast-out pointer-events-none' : 'anim-toast-in'
          } ${STYLE_MAP[t.tone]}`}
        >
          <span>{ICON_MAP[t.tone]}</span>
          <span className="flex-1 text-ink">{t.message}</span>
          {t.action && (
            <button
              type="button"
              data-testid="toast-action-btn"
              onClick={() => {
                t.action?.onClick();
                dismissToast(t.id);
              }}
              className="px-2 py-1 rounded-lg bg-accent-soft text-accent hover:bg-accent hover:text-accent-fg font-semibold transition-colors flex-shrink-0 cursor-pointer"
            >
              {t.action.label}
            </button>
          )}
          <button
            type="button"
            onClick={() => dismissToast(t.id)}
            className="text-ink-muted hover:text-ink p-0.5 flex-shrink-0 cursor-pointer"
            aria-label="Dismiss"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
};
