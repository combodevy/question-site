import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { MediaItem } from '@qs/shared';
import {
  isSafeImgUrl,
  parseMediaSegments,
  sanitizeTableHTML,
  type MediaSegment,
} from '@/lib/text';
import { lockBodyScroll } from '@/lib/scrollLock';
import { HighlightedText } from './HighlightedText';

export interface MediaContentProps {
  text: string;
  media?: MediaItem[];
  extraMedia?: MediaItem[];
  highlightQuery?: string;
  className?: string;
  compact?: boolean;
}

export const MediaContent: React.FC<MediaContentProps> = ({
  text,
  media,
  extraMedia,
  highlightQuery = '',
  className = '',
  compact = false,
}) => {
  const [zoomSrc, setZoomSrc] = useState<{ src: string; alt: string } | null>(null);
  const [failedSrcs, setFailedSrcs] = useState<Record<string, boolean>>({});
  const lightboxRef = useRef<HTMLDivElement | null>(null);
  const baseSegments = parseMediaSegments(text, media);
  const extraSegments: MediaSegment[] = [];
  if (Array.isArray(extraMedia) && extraMedia.length > 0) {
    for (const item of extraMedia) {
      if (!item) continue;
      if (item.type === 'table') {
        if (typeof item.html === 'string' && item.html) {
          extraSegments.push({
            kind: 'table',
            key: item.key,
            html: sanitizeTableHTML(item.html),
            caption: item.caption,
          });
        }
      } else if (isSafeImgUrl(item.src)) {
        extraSegments.push({
          kind: 'img',
          key: item.key,
          src: item.src,
          alt: item.alt || item.key || '配图',
        });
      }
    }
  }
  const segments = extraSegments.length > 0 ? [...baseSegments, ...extraSegments] : baseSegments;

  useEffect(() => {
    if (!zoomSrc) return;
    const unlock = lockBodyScroll();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.querySelector('[data-select-open="true"]')) return;
        const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]');
        const topDialog = dialogs.length > 0 ? dialogs[dialogs.length - 1] : null;
        if (topDialog && lightboxRef.current && topDialog !== lightboxRef.current) return;
        e.stopPropagation();
        setZoomSrc(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      unlock();
    };
  }, [zoomSrc]);

  return (
    <>
      <div className={`whitespace-pre-wrap break-words ${className}`}>
        {segments.map((seg, i) => {
          if (seg.kind === 'text') {
            return <HighlightedText key={i} text={seg.text} query={highlightQuery} />;
          }
          if (seg.kind === 'img') {
            const broken = Boolean(failedSrcs[seg.src]);
            return (
              <div key={i} className={compact ? 'my-1.5' : 'my-2.5'}>
                {broken ? (
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 text-[11px] text-amber-800 dark:text-amber-200 font-normal">
                    <span>图片加载失败 ({seg.alt || seg.key})</span>
                  </div>
                ) : (
                  <img
                    src={seg.src}
                    alt={seg.alt}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    onError={() =>
                      setFailedSrcs((prev) => (prev[seg.src] ? prev : { ...prev, [seg.src]: true }))
                    }
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setZoomSrc({ src: seg.src, alt: seg.alt });
                    }}
                    className={`max-w-full ${
                      compact ? 'max-h-40' : 'max-h-72'
                    } rounded-xl border border-line bg-white object-contain cursor-zoom-in`}
                  />
                )}
              </div>
            );
          }
          return (
            <div key={i} className="my-2.5">
              {seg.caption && (
                <div className="text-xs text-ink-muted mb-1 font-medium">{seg.caption}</div>
              )}
              <div
                className="media-table"
                dangerouslySetInnerHTML={{ __html: seg.html }}
              />
            </div>
          );
        })}
      </div>

      {zoomSrc &&
        (typeof document !== 'undefined'
          ? createPortal(
              <div
                ref={lightboxRef}
                role="dialog"
                aria-modal="true"
                aria-label={zoomSrc.alt || 'Image preview'}
                className="fixed inset-0 z-[70] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 cursor-zoom-out"
                onClick={(e) => {
                  e.stopPropagation();
                  setZoomSrc(null);
                }}
              >
                <img
                  src={zoomSrc.src}
                  alt={zoomSrc.alt}
                  referrerPolicy="no-referrer"
                  className="max-w-full max-h-[90dvh] rounded-xl bg-white object-contain shadow-2xl"
                />
              </div>,
              document.body,
            )
          : null)}
    </>
  );
};
