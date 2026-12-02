'use client';

import React from 'react';
import { LazyMotion, MotionConfig, domAnimation } from 'framer-motion';

export function MotionRoot({ children }: { children: React.ReactNode }) {
  return (
    <MotionConfig reducedMotion="user">
      <LazyMotion features={domAnimation}>{children}</LazyMotion>
    </MotionConfig>
  );
}
