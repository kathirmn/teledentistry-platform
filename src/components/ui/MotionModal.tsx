'use client';

import React from 'react';
import { AnimatePresence, m } from 'framer-motion';
import { MODAL_BACKDROP, MODAL_DIALOG } from '@/lib/motion';

export interface MotionModalProps {
  isOpen: boolean;
  onBackdropClick?: () => void;
  children: React.ReactNode;
  className?: string;
}

export function MotionModal({ isOpen, onBackdropClick, children, className = '' }: MotionModalProps) {
  return (
    <AnimatePresence>
      {isOpen && (
        <m.div
          {...MODAL_BACKDROP}
          className="fixed inset-0 z-[120] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          onMouseDown={(e) => e.target === e.currentTarget && onBackdropClick?.()}
        >
          <m.div {...MODAL_DIALOG} className={`glass-specular ${className}`}>
            {children}
          </m.div>
        </m.div>
      )}
    </AnimatePresence>
  );
}
