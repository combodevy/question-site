import React, { useEffect, useRef, useState } from 'react';
import type { MediaItem } from '@qs/shared';
import { parseMediaSegments } from '@/lib/text';
import { HighlightedText } from './HighlightedText';

export interface MediaContentProps {
  text: string;
  media?: MediaItem[];
  highlightQuery?: string;
  className?: string;
  compact?: boolean;
}

export const MediaContent: React.FC<MediaContentProps> = ({
  text,
  media,
  highlightQuery = '',
  className = '',
  compact = false,
}) => {
  const [zoomSrc, setZoomSrc] = useState<{ src: string; alt: string } | null>(null);
  const lightboxRef = useRef<HTMLDivElement | null>(null);
  const segments = parseMediaSegments(text, media);

  useEffect(() => {
    if (!zoomSrc) return;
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
    return () => window.removeEventListener('keydown', onKey);
  }, [zoomSrc]);

  return (
    <>
      <div className={`whitespace-pre-wrap break-words ${className}`}>
        {segments.map((seg, i) => {
          if (seg.kind === 'text') {
            return <HighlightedText key={i} text={seg.text} query={highlightQuery} />;
          }
          if (seg.kind === 'img') {
            return (
              <div key={i} className={compact ? 'my-1.5' : 'my-2.5'}>
                <img
                  src={seg.src}
                  alt={seg.alt}
                  loading="lazy"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setZoomSrc({ src: seg.src, alt: seg.alt });
                  }}
                  className={`max-w-full ${
                    compact ? 'max-h-40' : 'max-h-72'
                  } rounded-xl border border-line bg-white object-contain cursor-zoom-in`}
                />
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

      {zoomSrc && (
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
            className="max-w-full max-h-[90vh] rounded-xl bg-white object-contain shadow-2xl"
          />
        </div>
      )}
    </>
  );
};
