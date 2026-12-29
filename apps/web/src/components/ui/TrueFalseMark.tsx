import React from 'react';

interface TrueFalseMarkProps {
  ok: boolean;
  className?: string;
}

/**
 * Custom optically balanced geometric vector mark for True/False answers.
 */
export const TrueFalseMark: React.FC<TrueFalseMarkProps> = ({ ok, className = 'w-3.5 h-3.5' }) =>
  ok ? (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={`flex-shrink-0 ${className}`}
    >
      <path
        d="M3.25 8.5L6.5 11.75L12.75 4.5"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ) : (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={`flex-shrink-0 ${className}`}
    >
      <path
        d="M4.25 4.25L11.75 11.75M11.75 4.25L4.25 11.75"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
    </svg>
  );
