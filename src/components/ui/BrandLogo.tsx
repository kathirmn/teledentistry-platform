'use client';

import React from 'react';

export interface BrandLogoProps {
  size?: 'sm' | 'md' | 'lg';
  showWordmark?: boolean;
  subtitle?: string;
  compact?: boolean;
  className?: string;
}

const SIZE_MAP = {
  sm: { img: 'w-6 h-6', text: 'text-sm', sub: 'text-[11px]' },
  md: { img: 'w-7 h-7', text: 'text-base', sub: 'text-xs' },
  lg: { img: 'w-9 h-9', text: 'text-lg', sub: 'text-xs' },
} as const;

export function BrandLogo({
  size = 'md',
  showWordmark = true,
  subtitle,
  compact = false,
  className = '',
}: BrandLogoProps) {
  const s = SIZE_MAP[size];
  return (
    <span className={`inline-flex items-center gap-2 whitespace-nowrap shrink-0 select-none ${className}`}>
      {/* Light theme mark */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/brand/dentavision-mark.png"
        alt={showWordmark ? '' : 'Dentavision'}
        aria-hidden={showWordmark ? true : undefined}
        className={`brand-mark-light ${s.img} object-contain shrink-0`}
      />
      {/* Dark & High-Contrast theme mark */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/brand/dentavision-mark-dark.png"
        alt={showWordmark ? '' : 'Dentavision'}
        aria-hidden={showWordmark ? true : undefined}
        className={`brand-mark-dark ${s.img} object-contain shrink-0`}
      />
      {showWordmark && (
        <span className={`inline-flex items-baseline gap-1.5 ${compact ? 'hidden sm:inline-flex' : ''}`}>
          <span className={`font-display ${s.text} font-semibold tracking-[-0.025em] text-fg`}>
            Denta<span className="text-accent">vision</span>
          </span>
          {subtitle && (
            <span className={`${s.sub} font-medium text-fg-muted hidden md:inline`}>
              · {subtitle}
            </span>
          )}
        </span>
      )}
    </span>
  );
}
