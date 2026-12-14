/**
 * Shared client <-> server protocol contract (v1).
 * The server (CommonJS, server/*.js) mirrors these shapes with Zod schemas in server/validation.js.
 * Any change here MUST be reflected there.
 */
import type { CoreFeedType, FreezeFramePayload, LowBandwidthTier, NetworkStage, Participant, ParticipantRole, TelestrationStroke, VideoFeedType } from './webrtc-types';

// ---------------------------------------------------------------------------
// Room access tokens (issued + verified ONLY by the server, HS256 JWT via `jose`)
// ---------------------------------------------------------------------------
export type TokenKind = 'room' | 'invite' | 'pairing';

export interface RoomTokenClaims {
  kind: 'room';
  roomId: string;
  role: ParticipantRole; // authoritative role — never taken from the URL
  name: string;
  sub: string; // participantId
  exp: number;
  jti: string;
}

// sessionStorage key where the client keeps its room token for a room
export const roomTokenStorageKey = (roomId: string) => `td:token:${roomId.toUpperCase()}`;
export const ROOM_ID_PATTERN = /^CASE-[A-Z0-9]{6}$/;

// ---------------------------------------------------------------------------
// HTTP API (served by server.js / server/http-api.js). JSON in/out.
// Authenticated routes use `Authorization: Bearer <room token>`.
// Errors: { error: { code: string; message: string } } with 4xx/5xx status.
// ---------------------------------------------------------------------------
export interface CreateRoomRequest {
  name: string;
  institutionId?: string | null;
  departmentId?: string | null;
  chairLabel?: string;
  departmentLabel?: string;
}
export interface CreateRoomResponse {
  roomId: string;
  token: string; // junior-dentist room token
  inviteUrl: string; // `${APP_URL}/?room=<roomId>&invite=<inviteToken>` for the senior specialist
  inviteToken: string;
  expiresAt: number;
}
// POST /api/rooms/:roomId/join
export interface JoinRoomRequest { invite: string; name: string }
export interface JoinRoomResponse { token: string; role: ParticipantRole; roomId: string; expiresAt: number }
// POST /api/rooms/:roomId/invite  (junior Bearer) -> fresh invite link
export interface InviteResponse { inviteUrl: string; inviteToken: string; expiresAt: number }
// POST /api/rooms/:roomId/pairing  (junior Bearer)
export interface PairingResponse { pairingToken: string; url: string; lanUrls: string[]; expiresAt: number }
// POST /api/rooms/:roomId/pairing/redeem  { pairingToken }  -> single use
export interface RedeemPairingResponse { token: string; role: 'mobile-cam'; roomId: string; expiresAt: number }
// POST /api/rooms/:roomId/pairing/revoke  (junior Bearer) -> { ok: true }
// POST /api/rooms/:roomId/end  (junior Bearer) -> { ok: true }; emits session-ended, invalidates every room token
// GET  /api/ice-servers  (Bearer) -> IceServersResponse
export interface IceServersResponse { iceServers: RTCIceServer[]; ttlSeconds: number }
// POST /api/livekit-token (Bearer) -> 404 if SFU not configured
export interface LiveKitTokenResponse { url: string; token: string }
// POST /api/audit (Bearer) { event: ClientAuditEvent; meta?: Record<string, string | number | boolean> } -> 204
export type ClientAuditEvent =
  | 'snapshot_captured'
  | 'local_recording_started'
  | 'local_recording_stopped'
  | 'pdf_exported'
  | 'session_wrapup';
// GET /api/health -> { status: 'ok' | 'degraded', checks: Record<string, 'ok' | 'down' | 'disabled'> }

// ---------------------------------------------------------------------------
// Socket.IO events
// ---------------------------------------------------------------------------
export interface JoinRoomPayload { roomId: string; token: string }
export interface JoinErrorPayload { code: 'UNAUTHORIZED' | 'ROOM_FULL' | 'INVALID' | 'RATE_LIMITED' | 'REVOKED' | 'ENDED'; message: string }

export interface InstitutionFeatures {
  mobileCompanion: boolean;
  localRecording: boolean;
  freezeStudio: boolean;
}

export interface InstitutionDepartmentDetail {
  id: string;
  name: string;
  code: string | null;
  chairCount: number;
  checkpoints: string[];
}

export interface PublicInstitution {
  id: string;
  name: string;
  shortName: string;
  departments: string[];
  departmentDetails?: InstitutionDepartmentDetail[];
  features: InstitutionFeatures;
}

export interface HelpRequestState {
  active: boolean;
  checkpoint: string;
  targetStaffId: string | null;
  targetStaffName: string | null;
  requestedAt: number;
  ackByStaffId: string | null;
  ackByName: string | null;
}

export interface OnlineStaffInfo {
  staffId: string;
  fullName: string;
  departmentIds: string[];
  status: 'online' | 'in-call';
  roomId: string | null;
  chairLabel: string | null;
}

export interface RoomStatePayload {
  self: { id: string; name: string; role: ParticipantRole };
  participants: Array<{ id: string; name: string; role: ParticipantRole; socketId: string; joinedAt: number; streamEpoch: number }>;
  iceServers: RTCIceServer[];
  iceTtlSeconds: number;
  isLiveKitAvailable: boolean;
  recording: RecordingStatePayload | null;
  institutionId?: string | null;
  departmentId?: string | null;
  departmentName?: string | null;
  chairLabel?: string | null;
  departmentLabel?: string | null;
  previewActive?: boolean;
  previewIntervalMs?: number;
  institutionFeatures?: InstitutionFeatures;
  lanUltraHdEnabled?: boolean;
  allowSpecificStaffRequest?: boolean;
  checkpoints?: string[] | null;
  helpRequest?: HelpRequestState | null;
  onlineStaff?: OnlineStaffInfo[];
  localIp?: string;
  httpPort?: number;
  httpsPort?: number;
}

export interface RecordingStatePayload {
  isRecording: boolean;
  isPaused: boolean;
  startedBy: string; // display name
  startedByRole: ParticipantRole;
  mode: RecordingMode;
  timestamp: number; // ms epoch when recording started (or state changed)
  startedById?: string; // server-stamped participantId of the recorder (only they can stop it)
}
export type RecordingMode = 'follow-focus' | 'pip' | 'raw';

export interface ParticipantMediaStatePayload {
  participantId: string;
  audioMuted: boolean;
  videoEnabled: boolean;
  speaking?: boolean;
}

export interface MobileDeviceStatusPayload {
  batteryLevel: number | null; // 0..1
  charging: boolean | null;
  wakeLockActive: boolean;
}

export interface QosTelemetryPayload {
  rttMs: number;
  packetLossPercent: number;
  uplinkKbps: number;
  tier: 'optimal' | 'moderate' | 'critical';
  stage?: NetworkStage;
  shedCount?: number;
  recoveryCount?: number;
  qualityLimitationReason?: string;
  fps?: number;
}

export interface LowBandwidthStatePayload {
  tier: LowBandwidthTier;
  stage?: NetworkStage;
  pausedFeeds?: Partial<Record<VideoFeedType, boolean>>;
  requestedPauses?: VideoFeedType[];
  coreFeed?: CoreFeedType;
  recvLoss?: Record<string, number>;
  resumeFeed?: VideoFeedType;
}

/** Client -> server events (all payloads validated server-side, server stamps sender identity). */
export const ClientEvents = {
  JOIN_ROOM: 'join-room',
  SIGNAL: 'signal',
  TRACK_METADATA: 'track-metadata',
  TELESTRATION_STROKE: 'telestration-stroke',
  TELESTRATION_CLEAR: 'telestration-clear',
  REQUEST_HARDWARE_SNAPSHOT: 'request-hardware-snapshot',
  SNAPSHOT_CAPTURED: 'snapshot-captured', // FALLBACK ONLY (DataChannel is primary), max 10MB, relayed to others only
  FREEZE_ANNOTATION_UPDATE: 'freeze-annotation-update',
  LOW_BANDWIDTH_STATE: 'low-bandwidth-state',
  MOBILE_VISIBILITY_CHANGE: 'mobile-visibility-change',
  MOBILE_DEVICE_STATUS: 'mobile-device-status',
  CHAT_MESSAGE: 'chat-message',
  RECORDING_STATE_CHANGED: 'recording-state-changed',
  PARTICIPANT_MEDIA_STATE: 'participant-media-state',
  QOS_TELEMETRY: 'qos-telemetry', // server-side logging only, not relayed
  INSTITUTION_PREVIEW_FRAME: 'institution-preview-frame',
  CASE_UPDATE: 'case-update',
  FREEZE_STUDIO_STATE: 'freeze-studio-state',
  INSTITUTION_SNAPSHOT_SYNC: 'institution-snapshot-sync',
  INSTITUTION_WALL_JOIN: 'institution-wall-join',
  INSTITUTION_OBSERVE_ROOM: 'institution-observe-room',
  INSTITUTION_OBSERVE_LEAVE: 'institution-observe-leave',
  OBSERVER_SIGNAL: 'observer-signal',
} as const;

/** Server -> client only events. */
export const ServerEvents = {
  ROOM_STATE: 'room-state',
  JOIN_ERROR: 'join-error',
  ROOM_WARNING: 'room-warning',
  PEER_JOINED: 'peer-joined',
  PEER_LEFT: 'peer-left',
  PAIRING_REVOKED: 'pairing-revoked',
  ICE_SERVERS_REFRESHED: 'ice-servers-refreshed',
  SESSION_ENDED: 'session-ended',
  INSTITUTION_PREVIEW_DEMAND: 'institution-preview-demand',
  INSTITUTION_ROOM_PREVIEW: 'institution-room-preview',
  INSTITUTION_WALL_UPDATE: 'institution-wall-update',
  OBSERVER_START: 'observer-start',
  OBSERVER_STOP: 'observer-stop',
  OBSERVER_ROOM_STATE: 'observer-room-state',
  OBSERVER_ERROR: 'observer-error',
} as const;

// ---------------------------------------------------------------------------
// Institution Mode + Read-Only Admin CCTV Portal contracts
// ---------------------------------------------------------------------------
export interface InstitutionLoginRequest {
  institutionId: string;
  email: string;
  password: string;
}

export interface InstitutionSessionResponse {
  institutionId: string;
  institutionName: string;
  email: string;
  expiresAt?: number;
}

export interface InstitutionRoomSummary {
  roomId: string;
  institutionId: string;
  departmentId?: string | null;
  departmentName?: string | null;
  chairLabel?: string | null;
  departmentLabel: string | null;
  createdAt: number;
  juniorName: string | null;
  seniorPresent: boolean;
  seniorName: string | null;
  activeSeniors?: Array<{ staffId: string | null; name: string; joinedAt: number }>;
  mobileConnected: boolean;
  participantCount: number;
  networkStage: NetworkStage;
  activeFeeds: VideoFeedType[];
  snapshotCount: number;
  findingCount: number;
  helpRequest?: HelpRequestState | null;
  preview: { dataUrl: string; feedType: VideoFeedType; capturedAt: number } | null;
  previewDisabled?: boolean;
}

export interface StaffChairSummary extends InstitutionRoomSummary {
  sameLanHint: boolean;
  lanAllowed: boolean;
}

export interface InstitutionDepartment {
  id: string;
  institutionId: string;
  name: string;
  code: string | null;
  chairCount: number;
  checkpoints: string[];
  status: 'active' | 'archived';
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export interface InstitutionStaffMember {
  id: string;
  institutionId: string;
  fullName: string;
  email: string;
  designation: string;
  status: 'active' | 'disabled';
  tokenVersion: number;
  canViewAllDepartments: boolean | null;
  maxGridChairs: number;
  departmentIds: string[];
  primaryDepartmentId: string | null;
  lastLoginAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface FloorPolicies {
  staffCrossDepartmentAccess: boolean;
  maxStaffGridChairs: number;
  hybridGridMode: 'auto' | 'cloud-only';
  lanUltraHdEnabled: boolean;
  allowSpecificStaffRequest: boolean;
  occupiedChairPolicy: 'mutual' | 'handover-only' | 'block';
}

export interface StaffSessionResponse {
  staffId: string;
  institutionId: string;
  institutionName: string;
  email: string;
  fullName: string;
  designation: string;
  departmentIds: string[];
  primaryDepartmentId: string | null;
  canViewAllDepartments: boolean;
  maxGridChairs: number;
  departments: InstitutionDepartment[];
  policies: FloorPolicies;
}

export interface ChairProposalPayload {
  proposalId: string;
  roomId: string;
  chairLabel: string;
  fromStaffId: string;
  fromName: string;
  mode: 'co-consult' | 'handover';
}

export interface InstitutionRoomsResponse {
  institutionId: string;
  rooms: InstitutionRoomSummary[];
}

export interface InstitutionPreviewFramePayload {
  dataUrl: string;
  feedType: VideoFeedType;
  width: number;
  height: number;
  capturedAt: number;
}

export interface CaseUpdatePayload {
  patientAlias: string;
  clinicName: string;
  chiefComplaint: string;
  provisionalDiagnosis: string;
  treatmentPlan: string;
  followUp: string;
  notes: string;
}

export interface FreezeStudioStatePayload {
  open: boolean;
  snapshotId?: string;
}

export interface InstitutionSnapshotSyncPayload {
  action: 'upsert' | 'delete';
  snapshot?: FreezeFramePayload;
  snapshotId?: string;
}

export interface ObserverRoomStatePayload {
  roomId: string;
  institutionId: string;
  departmentLabel: string | null;
  createdAt: number;
  participants: Participant[];
  iceServers: RTCIceServer[];
  iceTtlSeconds: number;
  isLiveKitAvailable: boolean;
  observerAudioAllowed?: boolean;
  recording: RecordingStatePayload | null;
  networkStage: NetworkStage;
  pausedFeeds: Partial<Record<VideoFeedType, boolean>>;
  caseDetails: CaseUpdatePayload | null;
  chatHistory: Array<{ id: string; senderId: string; senderName: string; senderRole: ParticipantRole; text: string; timestamp: number }>;
  snapshots: FreezeFramePayload[];
  activeFreeze: FreezeStudioStatePayload | null;
  recentStrokes: TelestrationStroke[];
}

export interface ObserverSignalPayload {
  targetId: string;
  signal: unknown;
  streamType?: VideoFeedType;
  trackMeta?: Array<{ trackId: string; streamId?: string; feedType: VideoFeedType }>;
}

/** Server-stamped relay envelope for `signal` and `track-metadata`. targetPeerId on emit is the peer's socketId. */
export interface RelayedSignalPayload {
  senderPeerId: string; // socket id
  senderId: string; // participantId (token sub)
  senderRole: ParticipantRole;
  senderStreamEpoch: number;
  signal?: unknown;
  tracks?: unknown;
  streamType?: VideoFeedType;
  trackMeta?: unknown;
}

export interface PeerLeftPayload { socketId: string; participantId: string; role: ParticipantRole; streamEpoch: number }

/** Sent to everyone when the junior clinician ends the consultation. All room tokens become invalid (HTTP 401/410 code ENDED). */
export interface SessionEndedPayload { endedBy: { id: string; name: string; role: ParticipantRole }; at: number }

export interface IceServersRefreshedPayload { iceServers: RTCIceServer[]; iceTtlSeconds: number }

export const SNAPSHOT_SOCKET_MAX_BYTES = 10 * 1024 * 1024;

export type { ParticipantRole, VideoFeedType };
