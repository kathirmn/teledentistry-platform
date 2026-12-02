'use client';

import React from 'react';
import { AnimatePresence, m } from 'framer-motion';
import { POPOVER_MOTION } from '@/lib/motion';

export interface MotionPopoverProps {
  isOpen: boolean;
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
}

export function MotionPopover({ isOpen, children, className = '', style }: MotionPopoverProps) {
  return (
    <AnimatePresence>
      {isOpen && (
        <m.div {...POPOVER_MOTION} style={style} className={`glass-specular ${className}`}>
          {children}
        </m.div>
      )}
    </AnimatePresence>
  );
}
