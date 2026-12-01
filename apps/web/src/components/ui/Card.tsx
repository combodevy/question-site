import React from 'react';

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  padding?: 'none' | 'sm' | 'md' | 'lg';
}

const PAD_CLS = {
  none: '',
  sm: 'p-3.5',
  md: 'p-5',
  lg: 'p-6 sm:p-7',
};

export const Card = React.forwardRef<HTMLDivElement, CardProps>(
  ({ padding = 'md', className = '', children, ...rest }, ref) => (
    <div
      ref={ref}
      className={`bg-surface border border-line rounded-2xl shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition-all duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${PAD_CLS[padding]} ${className}`}
      {...rest}
    >
      {children}
    </div>
  ),
);
Card.displayName = 'Card';
