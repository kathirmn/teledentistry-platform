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

export const SPRING_PILL = {
  type: 'spring' as const,
  stiffness: 460,
  damping: 35,
  mass: 0.75,
};

export const SPRING_PANEL = {
  type: 'spring' as const,
  stiffness: 360,
  damping: 32,
  mass: 0.85,
};

export const SPRING_POP = {
  type: 'spring' as const,
  stiffness: 480,
  damping: 28,
  mass: 0.7,
};

export const TRANSITION_SURFACE_IN = {
  duration: 0.18,
  ease: [0.22, 1, 0.36, 1] as const,
};

export const TRANSITION_SURFACE_OUT = {
  duration: 0.12,
  ease: [0.4, 0, 1, 1] as const,
};

export const EASE_SURFACE = TRANSITION_SURFACE_IN;

export const MODAL_BACKDROP = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
  transition: { duration: 0.15 },
};

export const MODAL_DIALOG = {
  initial: { opacity: 0, scale: 0.96, y: 6 },
  animate: { opacity: 1, scale: 1, y: 0 },
  exit: { opacity: 0, scale: 0.97, y: 4 },
  transition: TRANSITION_SURFACE_IN,
};

export const POPOVER_MOTION = {
  initial: { opacity: 0, scale: 0.97, y: 6 },
  animate: { opacity: 1, scale: 1, y: 0 },
  exit: { opacity: 0, scale: 0.97, y: 4 },
  transition: TRANSITION_SURFACE_IN,
};
