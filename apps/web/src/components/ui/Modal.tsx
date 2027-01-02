import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useAnimatedPresence } from '@/hooks/useAnimatedPresence';
import { lockBodyScroll } from '@/lib/scrollLock';

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  closeOnBackdrop?: boolean;
  closeOnEsc?: boolean;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

const SIZE_CLS = {
  sm: 'max-w-md',
  md: 'max-w-xl',
  lg: 'max-w-3xl',
  xl: 'max-w-5xl',
};

export const Modal: React.FC<ModalProps> = ({
  open,
  onClose,
  title,
  subtitle,
  size = 'md',
  closeOnBackdrop = true,
  closeOnEsc = true,
  footer,
  children,
}) => {
  const { mounted, phase } = useAnimatedPresence(open, 200);
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const backdropDownRef = useRef(false);
  const [isInLabTheme, setIsInLabTheme] = useState(
    () => typeof document !== 'undefined' && Boolean(document.querySelector('.lab-theme')),
  );

  useLayoutEffect(() => {
    if (!mounted) return;
    if (anchorRef.current) {
      setIsInLabTheme(Boolean(anchorRef.current.closest('.lab-theme')));
    }
  }, [mounted]);

  useEffect(() => {
    if (!open) return;
    return lockBodyScroll();
  }, [open]);

  useEffect(() => {
    if (!open || !closeOnEsc) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.querySelector('[data-select-open="true"]')) return;
        const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]');
        const topDialog = dialogs.length > 0 ? dialogs[dialogs.length - 1] : null;
        if (topDialog && dialogRef.current && topDialog !== dialogRef.current) return;
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, closeOnEsc, onClose]);

  if (!mounted) return null;
  const exiting = phase === 'exit';

  const modalNode = (
    <div
      data-state={exiting ? 'closing' : 'open'}
      className={`${isInLabTheme ? 'lab-theme ' : ''}fixed inset-0 z-50 flex items-end sm:items-center justify-center p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:p-5 bg-black/45 backdrop-blur-[2px] ${
        exiting ? 'anim-fade-out pointer-events-none' : 'anim-fade-in'
      }`}
      onPointerDown={(e) => {
        backdropDownRef.current = open && closeOnBackdrop && e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (backdropDownRef.current && open && closeOnBackdrop && e.target === e.currentTarget) {
          e.stopPropagation();
          onClose();
        }
        backdropDownRef.current = false;
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        className={`w-full ${SIZE_CLS[size]} max-h-[90dvh] flex flex-col bg-surface border border-line rounded-2xl shadow-2xl overflow-hidden ${
          exiting ? 'anim-modal-out' : 'anim-modal-in'
        }`}
      >
        <div className="flex items-start justify-between gap-3 px-4 sm:px-5 py-3.5 sm:py-4 border-b border-line">
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-ink truncate">{title}</h3>
            {subtitle && <div className="text-xs text-ink-muted mt-0.5">{subtitle}</div>}
          </div>
          <button
            type="button"
            onClick={() => {
              if (open) onClose();
            }}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-muted transition-all duration-200 hover:rotate-90 active:scale-90 flex-shrink-0 cursor-pointer"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div
          className={`flex-1 min-h-0 overflow-y-auto overscroll-contain custom-scroll px-4 sm:px-5 py-3.5 sm:py-4 ${
            !footer ? 'pb-[max(1rem,env(safe-area-inset-bottom))] sm:pb-4' : ''
          }`}
        >
          {children}
        </div>
        {footer && (
          <div className="px-4 sm:px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:py-3.5 border-t border-line bg-surface-muted/40 flex flex-wrap items-center justify-end gap-2">
            {footer}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      <span ref={anchorRef} style={{ display: 'none' }} aria-hidden="true" />
      {typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode}
    </>
  );
};
