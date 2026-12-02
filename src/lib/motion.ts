/**
 * Shared Framer Motion presets for Teledentistry.
 * Strictly GPU-composited properties (transform, opacity) for zero-jank WebRTC video.
 */

export const SPRING_SNAPPY = {
  type: 'spring' as const,
  stiffness: 450,
  damping: 34,
  mass: 0.8,
};

export const SPRING_PANEL = {
  type: 'spring' as const,
  stiffness: 360,
  damping: 32,
  mass: 0.9,
};

export const EASE_SURFACE = {
  duration: 0.18,
  ease: [0.22, 1, 0.36, 1] as const,
};

export const MODAL_BACKDROP = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
  transition: { duration: 0.16 },
};

export const MODAL_DIALOG = {
  initial: { opacity: 0, scale: 0.96 },
  animate: { opacity: 1, scale: 1 },
  exit: { opacity: 0, scale: 0.97 },
  transition: EASE_SURFACE,
};

export const POPOVER_MOTION = {
  initial: { opacity: 0, scale: 0.95, y: -4 },
  animate: { opacity: 1, scale: 1, y: 0 },
  exit: { opacity: 0, scale: 0.96, y: -2 },
  transition: EASE_SURFACE,
};
