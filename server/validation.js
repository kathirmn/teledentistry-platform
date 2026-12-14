'use strict';
const { z } = require('zod');

const INSTITUTION_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,48}$/;

/** Mirrors src/lib/protocol.ts. Unknown keys are stripped (so client-sent identity fields never survive). */
const ROOM_ID_PATTERN = /^CASE-[A-Z0-9]{6}$/;
const SNAPSHOT_SOCKET_MAX_BYTES = 10 * 1024 * 1024;

const shortStr = z.string().min(1).max(128);
const optShort = z.string().max(128).optional();
const role = z.enum(['junior-dentist', 'senior-doctor', 'mobile-cam']);
const feedType = z.enum(['webcam', 'intraoral', 'mobile', 'senior-cam']);
const networkStage = z.enum(['lan-ultra', 'optimal', 'balanced', 'shed-1', 'shed-2', 'survival']);
const pausedFeedsSchema = z
  .object({
    intraoral: z.boolean().optional(),
    webcam: z.boolean().optional(),
    'senior-cam': z.boolean().optional(),
    mobile: z.boolean().optional(),
  })
  .strict()
  .optional();
const num = z.number().finite();
const point = z.object({ x: num, y: num });
const color = z.string().max(40);

const roomIdSchema = z
  .string()
  .max(32)
  .transform((s) => s.trim().toUpperCase())
  .pipe(z.string().regex(ROOM_ID_PATTERN));

const stroke = z.object({
  id: shortStr,
  tool: z.enum(['laser', 'pen', 'arrow', 'circle', 'rectangle', 'badge', 'text']),
  color,
  width: num.min(0).max(1000),
  points: z.array(point).max(5000),
  text: z.string().max(500).optional(),
  feedType,
  authorId: optShort,
  authorName: z.string().max(100).optional(),
  authorRole: role.optional(),
  timestamp: num,
  isTransient: z.boolean().optional(),
});

const badge = z.object({
  id: shortStr,
  toothNumber: z.string().max(8),
  system: z.enum(['FDI', 'Universal']),
  conditionTag: z.string().max(100).optional(),
  position: point,
  color,
});

const sdpOrCandidate = z
  .object({
    type: z.string().max(32).optional(),
    sdp: z.string().max(262144).optional(),
    candidate: z.string().max(4096).optional(),
    sdpMid: z.string().max(64).nullable().optional(),
    sdpMLineIndex: z.number().int().min(0).max(65535).nullable().optional(),
    usernameFragment: z.string().max(256).nullable().optional(),
    payload: z.unknown().optional(),
  })
  .strip();

const trackMetaItem = z.object({ trackId: shortStr, streamId: optShort, feedType });

const emptyOk = (schema) => z.preprocess((v) => (v === undefined || v === null ? {} : v), schema);

const INSTITUTION_SNAPSHOT_MAX_BYTES = 280_000;
const INSTITUTION_PREVIEW_MAX_BYTES = 65_536;

const departmentLabelSchema = z
  .string()
  .transform((s) => s.replace(/[\u0000-\u001f\u007f<>]/g, '').trim())
  .pipe(z.string().max(80))
  .optional();

const institutionSnapshot = z.object({
  id: shortStr,
  feedType,
  dataUrl: z.string().max(INSTITUTION_SNAPSHOT_MAX_BYTES).startsWith('data:image/'),
  originalWidth: z.number().int().min(1).max(20000),
  originalHeight: z.number().int().min(1).max(20000),
  timestamp: num,
  notes: z.string().max(5000).optional(),
  capturedBy: z.object({ id: shortStr, name: z.string().max(100), role }).optional(),
  annotations: z.object({ strokes: z.array(stroke).max(2000), badges: z.array(badge).max(500) }).optional(),
});

const eventSchemas = {
  'join-room': z.object({ roomId: roomIdSchema, token: z.string().min(1).max(4096) }),
  signal: z.object({
    targetPeerId: shortStr,
    signal: sdpOrCandidate,
    streamType: feedType.optional(),
    trackMeta: z.array(trackMetaItem).max(16).optional(),
  }),
  'track-metadata': z.object({ targetPeerId: shortStr, tracks: z.array(trackMetaItem).max(16) }),
  'telestration-stroke': stroke,
  'telestration-clear': emptyOk(z.object({ feedType: feedType.optional() })),
  'request-hardware-snapshot': emptyOk(z.object({ feedType: feedType.optional() })),
  'snapshot-captured': z.object({
    id: shortStr,
    feedType,
    dataUrl: z.string().max(SNAPSHOT_SOCKET_MAX_BYTES).startsWith('data:image/'),
    originalWidth: z.number().int().min(1).max(20000),
    originalHeight: z.number().int().min(1).max(20000),
    timestamp: num,
    notes: z.string().max(5000).optional(),
    annotations: z.object({ strokes: z.array(stroke).max(2000), badges: z.array(badge).max(500) }).optional(),
  }),
  'freeze-annotation-update': z.object({
    id: optShort,
    snapshotId: optShort,
    feedType: feedType.optional(),
    strokes: z.array(stroke).max(2000).optional(),
    badges: z.array(badge).max(500).optional(),
    notes: z.string().max(5000).optional(),
    timestamp: num.optional(),
  }),
  'low-bandwidth-state': z.object({
    tier: z.enum(['optimal', 'moderate', 'critical']),
    stage: networkStage.optional(),
    pausedFeeds: pausedFeedsSchema,
    requestedPauses: z.array(feedType).max(4).optional(),
    coreFeed: z.enum(['intraoral', 'mobile']).optional(),
    recvLoss: z.record(z.string().max(64), num.min(0).max(100)).refine((m) => Object.keys(m).length <= 8).optional(),
    resumeFeed: feedType.optional(),
  }),
  'mobile-visibility-change': z.object({ isBackgrounded: z.boolean() }),
  'mobile-device-status': z.object({
    batteryLevel: z.number().min(0).max(1).nullable(),
    charging: z.boolean().nullable(),
    wakeLockActive: z.boolean(),
  }),
  'chat-message': z.object({ text: z.string().trim().min(1).max(2000) }),
  'recording-state-changed': z.object({
    isRecording: z.boolean(),
    isPaused: z.boolean().default(false),
    mode: z.enum(['follow-focus', 'pip', 'raw']),
    timestamp: num.optional(),
  }),
  'participant-media-state': z.object({
    participantId: optShort,
    audioMuted: z.boolean(),
    videoEnabled: z.boolean(),
    speaking: z.boolean().optional(),
  }),
  'qos-telemetry': z.object({
    rttMs: num.min(0).max(1e6),
    packetLossPercent: num.min(0).max(100),
    uplinkKbps: num.min(0).max(1e7),
    tier: z.enum(['optimal', 'moderate', 'critical']),
    stage: networkStage.optional(),
    shedCount: num.min(0).max(1e6).optional(),
    recoveryCount: num.min(0).max(1e6).optional(),
    qualityLimitationReason: z.string().max(64).optional(),
    fps: num.min(0).max(1000).optional(),
  }),
  'institution-preview-frame': z.object({
    dataUrl: z.string().max(INSTITUTION_PREVIEW_MAX_BYTES).startsWith('data:image/'),
    feedType,
    width: z.number().int().min(1).max(640),
    height: z.number().int().min(1).max(360),
    capturedAt: num,
  }),
  'case-update': z.object({
    patientAlias: z.string().max(80),
    clinicName: z.string().max(120),
    chiefComplaint: z.string().max(500),
    provisionalDiagnosis: z.string().max(500),
    treatmentPlan: z.string().max(1500),
    followUp: z.string().max(800),
    notes: z.string().max(2000),
  }),
  'freeze-studio-state': z.object({
    open: z.boolean(),
    snapshotId: optShort,
  }),
  'institution-snapshot-sync': z.object({
    action: z.enum(['upsert', 'delete']),
    snapshot: institutionSnapshot.optional(),
    snapshotId: optShort,
  }),
  'institution-wall-join': emptyOk(z.object({})),
  'institution-observe-room': z.object({ roomId: roomIdSchema }),
  'institution-observe-leave': emptyOk(z.object({ roomId: roomIdSchema.optional() })),
  'observer-signal': z.object({
    targetId: shortStr,
    signal: sdpOrCandidate,
    streamType: feedType.optional(),
    trackMeta: z.array(trackMetaItem).max(16).optional(),
  }),
  'staff-floor-join': emptyOk(z.object({})),
  'staff-tile-camera': z.object({
    roomId: z.union([roomIdSchema, z.literal('all')]),
    camera: z.enum(['auto', 'intraoral', 'webcam', 'mobile']),
  }),
  'floor-grid-signal': z.object({
    roomId: roomIdSchema,
    targetId: shortStr,
    signal: sdpOrCandidate,
  }),
  'floor-grid-peer-ready': z.object({
    roomId: roomIdSchema,
    visible: z.boolean().optional(),
    targetFps: z.number().min(0.5).max(5).optional(),
  }),
  'junior-help-request': z.object({
    checkpoint: z.string().trim().min(1).max(60),
    targetStaffId: z.string().uuid().nullable().optional(),
  }),
  'junior-help-cancel': emptyOk(z.object({})),
  'staff-help-ack': z.object({ roomId: roomIdSchema }),
  'staff-help-reassign': z.object({
    roomId: roomIdSchema,
    targetStaffId: z.string().uuid().nullable(),
  }),
  'staff-chair-propose': z.object({
    roomId: roomIdSchema,
    mode: z.enum(['co-consult', 'handover']),
  }),
  'staff-chair-decision': z.object({
    proposalId: shortStr,
    decision: z.enum(['co-consult', 'handover', 'decline']),
  }),
};

/** @returns {{ok:true,data:any}|{ok:false,error:string}} */
function validateEvent(event, payload) {
  const schema = eventSchemas[event];
  if (!schema) return { ok: false, error: 'unknown event' };
  const r = schema.safeParse(payload);
  if (!r.success) {
    const i = r.error.issues[0];
    return { ok: false, error: `${i.path.join('.') || '(root)'}: ${i.message}` };
  }
  return { ok: true, data: r.data };
}

// ---- HTTP bodies ----
const displayName = z
  .string()
  .transform((s) => s.replace(/[\u0000-\u001f\u007f<>]/g, '').trim())
  .pipe(z.string().min(1).max(60));

const institutionSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(INSTITUTION_SLUG_PATTERN, 'Institution slug must be 2-49 lowercase letters, digits, or hyphens');

const featuresSchema = z.object({
  mobileCompanion: z.boolean().optional(),
  localRecording: z.boolean().optional(),
  freezeStudio: z.boolean().optional(),
});

const institutionSettingsSchema = z.object({
  maxActiveRooms: z.number().int().min(1).max(500).optional(),
  maxConcurrentObservers: z.number().int().min(1).max(20).optional(),
  cctvPreviewEnabled: z.boolean().optional(),
  cctvPreviewIntervalSec: z.number().min(4).max(15).optional(),
  observerAudioAllowed: z.boolean().optional(),
  staffCrossDepartmentAccess: z.boolean().optional(),
  maxStaffGridChairs: z.number().int().min(1).max(20).optional(),
  hybridGridMode: z.enum(['auto', 'cloud-only']).optional(),
  lanUltraHdEnabled: z.boolean().optional(),
  allowSpecificStaffRequest: z.boolean().optional(),
  occupiedChairPolicy: z.enum(['mutual', 'handover-only', 'block']).optional(),
  features: featuresSchema.optional(),
});

const chairLabelSchema = z
  .string()
  .transform((s) => s.replace(/[\u0000-\u001f\u007f<>]/g, '').trim())
  .pipe(z.string().max(40))
  .optional();

const checkpointListSchema = z.array(z.string().trim().min(1).max(40)).min(1).max(12);

const httpSchemas = {
  createRoom: z.object({
    name: displayName,
    institutionId: institutionSlugSchema.nullable().optional(),
    departmentId: z.string().uuid().nullable().optional(),
    chairLabel: chairLabelSchema,
    departmentLabel: departmentLabelSchema,
  }),
  institutionLogin: z.object({
    institutionId: institutionSlugSchema,
    email: z.string().trim().min(1).max(128).transform((s) => s.toLowerCase()),
    password: z.string().min(1).max(256),
  }),
  staffLogin: z.object({
    institutionId: institutionSlugSchema,
    email: z.string().trim().min(1).max(128).transform((s) => s.toLowerCase()),
    password: z.string().min(1).max(256),
  }),
  staffJoinToken: emptyOk(
    z.object({
      approvalId: z.string().max(128).optional(),
    })
  ),
  createDepartment: z.object({
    name: displayName,
    code: z.string().trim().max(12).nullable().optional(),
    chairCount: z.number().int().min(1).max(100).optional(),
    checkpoints: checkpointListSchema.optional(),
  }),
  updateDepartment: z.object({
    name: displayName.optional(),
    code: z.string().trim().max(12).nullable().optional(),
    chairCount: z.number().int().min(1).max(100).optional(),
    checkpoints: checkpointListSchema.optional(),
    status: z.enum(['active', 'archived']).optional(),
  }),
  createStaff: z.object({
    fullName: displayName,
    email: z.string().trim().email().max(128).transform((s) => s.toLowerCase()),
    designation: z.string().trim().min(1).max(40).default('Senior Staff'),
    password: z.string().min(10, 'Password must be at least 10 characters').max(256),
    departmentIds: z.array(z.string().uuid()).max(30).default([]),
    primaryDepartmentId: z.string().uuid().nullable().optional(),
    canViewAllDepartments: z.boolean().nullable().optional(),
    maxGridChairs: z.number().int().min(1).max(20).optional(),
  }),
  updateStaff: z.object({
    fullName: displayName.optional(),
    designation: z.string().trim().min(1).max(40).optional(),
    status: z.enum(['active', 'disabled']).optional(),
    password: z.string().min(10, 'Password must be at least 10 characters').max(256).optional(),
    departmentIds: z.array(z.string().uuid()).max(30).optional(),
    primaryDepartmentId: z.string().uuid().nullable().optional(),
    canViewAllDepartments: z.boolean().nullable().optional(),
    maxGridChairs: z.number().int().min(1).max(20).optional(),
    forceSignOut: z.boolean().optional(),
  }),
  updateFloorPolicies: z.object({
    staffCrossDepartmentAccess: z.boolean().optional(),
    maxStaffGridChairs: z.number().int().min(1).max(20).optional(),
    hybridGridMode: z.enum(['auto', 'cloud-only']).optional(),
    lanUltraHdEnabled: z.boolean().optional(),
    allowSpecificStaffRequest: z.boolean().optional(),
    occupiedChairPolicy: z.enum(['mutual', 'handover-only', 'block']).optional(),
  }),
  superadminLogin: z.object({
    email: z.string().trim().min(1).max(128).transform((s) => s.toLowerCase()),
    password: z.string().min(1).max(256),
  }),
  createInstitution: z.object({
    id: institutionSlugSchema,
    name: displayName,
    shortName: displayName.optional(),
    departments: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
    settings: institutionSettingsSchema.optional(),
  }),
  updateInstitution: z.object({
    name: displayName.optional(),
    shortName: displayName.optional(),
    status: z.enum(['active', 'suspended']).optional(),
    departments: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
    settings: institutionSettingsSchema.optional(),
  }),
  createAdmin: z.object({
    fullName: displayName,
    email: z.string().trim().email().max(128).transform((s) => s.toLowerCase()),
    roleLabel: z.string().trim().min(1).max(40).default('Admin'),
    password: z.string().min(10, 'Password must be at least 10 characters').max(256),
  }),
  updateAdmin: z.object({
    fullName: displayName.optional(),
    roleLabel: z.string().trim().min(1).max(40).optional(),
    status: z.enum(['active', 'disabled']).optional(),
    password: z.string().min(10, 'Password must be at least 10 characters').max(256).optional(),
    forceSignOut: z.boolean().optional(),
  }),
  updatePlatformConfig: z.object({
    cctvPreviewIntervalSec: z.number().min(4).max(15).optional(),
    maxConcurrentObservers: z.number().int().min(1).max(20).optional(),
    maxActiveRooms: z.number().int().min(1).max(500).optional(),
    defaultObserverAudioAllowed: z.boolean().optional(),
    allowNormalMode: z.boolean().optional(),
    maintenanceNotice: z.string().max(500).optional(),
    defaultFeatures: featuresSchema.optional(),
  }),
  joinRoom: z.object({ invite: z.string().min(1).max(4096), name: displayName }),
  redeemPairing: z.object({ pairingToken: z.string().min(1).max(4096) }),
  audit: z.object({
    event: z.enum(['snapshot_captured', 'local_recording_started', 'local_recording_stopped', 'pdf_exported', 'session_wrapup']),
    meta: z
      .record(z.string().max(40), z.union([z.string().max(200), z.number().finite(), z.boolean()]))
      .refine((m) => Object.keys(m).length <= 20, 'too many meta keys')
      .optional(),
  }),
};

module.exports = { eventSchemas, validateEvent, httpSchemas, roomIdSchema, ROOM_ID_PATTERN, SNAPSHOT_SOCKET_MAX_BYTES, displayName };
