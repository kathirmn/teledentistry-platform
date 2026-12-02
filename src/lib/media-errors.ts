/**
 * Classifies getUserMedia / device errors into user-facing recovery guidance.
 */
export type MediaDeviceKind = 'camera' | 'microphone' | 'camera and microphone';

export type MediaErrorKind =
  | 'permission-denied'
  | 'not-found'
  | 'in-use'
  | 'overconstrained'
  | 'insecure-context'
  | 'unsupported'
  | 'aborted'
  | 'unknown';

export interface MediaErrorInfo {
  kind: MediaErrorKind;
  /** Original DOMException/Error name (e.g. NotAllowedError). */
  name: string;
  title: string;
  steps: string[];
  /** Short hint suitable for a one-line status chip. */
  hint: string;
}

function errorName(err: unknown): string {
  if (err && typeof err === 'object') {
    const n = (err as { name?: unknown }).name;
    if (typeof n === 'string' && n) return n;
  }
  return 'Error';
}

export function classifyMediaError(err: unknown, device: MediaDeviceKind = 'camera'): MediaErrorInfo {
  const name = errorName(err);
  const message = err && typeof err === 'object' && typeof (err as { message?: unknown }).message === 'string'
    ? ((err as { message: string }).message)
    : '';
  const noun = device;

  if (typeof window !== 'undefined' && !window.isSecureContext) {
    return {
      kind: 'insecure-context',
      name,
      title: `${cap(noun)} blocked: page is not secure`,
      hint: 'Open the HTTPS address of this app.',
      steps: [
        'Browsers only allow camera and microphone on HTTPS or localhost.',
        'Open the app using its https:// address (not a plain http:// LAN address).',
        'If you are on the clinic LAN, use the secure link shown on the clinic PC.',
      ],
    };
  }
  if (typeof navigator !== 'undefined' && !navigator.mediaDevices?.getUserMedia) {
    return {
      kind: 'unsupported',
      name,
      title: 'This browser cannot access media devices',
      hint: 'Use a current Chrome, Edge, Firefox or Safari.',
      steps: ['Update your browser or switch to the latest Chrome, Edge, Firefox or Safari.', 'Make sure the page is opened over HTTPS.'],
    };
  }

  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
    case 'PermissionDeniedError':
      return {
        kind: 'permission-denied',
        name,
        title: `${cap(noun)} permission is blocked`,
        hint: `Allow ${noun} access in the address bar, then Retry.`,
        steps: [
          `Click the lock (or camera) icon at the left of the address bar and set ${noun} to Allow.`,
          'If Windows/macOS privacy settings block the browser, enable camera/microphone access for it in system Settings > Privacy.',
          'Reload permissions with the Retry button below (a page reload may be needed in Safari).',
        ],
      };
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return {
        kind: 'not-found',
        name,
        title: `No ${noun} found`,
        hint: `Plug in or enable a ${noun}, then Retry.`,
        steps: [
          `Check that the ${noun} is plugged in firmly (try a different USB port; avoid unpowered hubs).`,
          'Check it is not disabled in Device Manager (Windows) or System Settings.',
          'Click Retry after reconnecting the device.',
        ],
      };
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return {
        kind: 'in-use',
        name,
        title: `${cap(noun)} is busy or cannot be started`,
        hint: 'Close other apps using it (Camera, Zoom, Teams), then Retry.',
        steps: [
          'Close Windows Camera, Zoom, Teams, Meet or any other app or browser tab that is using the device.',
          'Unplug and re-plug the USB device, then click Retry.',
          'If it still fails, restart the browser; as a last resort reboot the PC.',
        ],
      };
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return {
        kind: 'overconstrained',
        name,
        title: `The selected ${noun} does not support the requested settings`,
        hint: 'Choose another device or retry with default settings.',
        steps: [
          'The previously chosen device may be unplugged. Pick another from the device list.',
          'Click Retry to start with default settings.',
        ],
      };
    case 'TypeError':
      return {
        kind: 'unsupported',
        name,
        title: 'Invalid media request',
        hint: 'Reload the page and try again.',
        steps: ['Reload the page and try again.', message || 'If this keeps happening, contact support with the browser name and version.'],
      };
    default:
      return {
        kind: 'unknown',
        name,
        title: `Could not start ${noun}`,
        hint: 'Retry; if it persists, reload the page.',
        steps: [message ? `Browser said: ${message}` : 'The browser did not give a reason.', 'Click Retry, or reload the page.', 'Check the device is connected and not used by another app.'],
      };
  }
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
