// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { startApp, http, connect, joinAs, once, collect, expectNone, closeAll, newRoomId } from './helpers.mjs';

let ctx, call, roomId;
beforeEach(async () => { ctx = await startApp(); call = http(ctx.url); roomId = newRoomId(); });
afterEach(async () => { closeAll(); await ctx.app.close(); });

const tok = (role, name, sub, extra = {}) => ctx.app.tokens.signRoom({ roomId, role, name, sub, ...extra }).then((r) => r.token);
const join = async (role, name, sub, extra) => joinAs(ctx.url, roomId, await tok(role, name, sub, extra));
const pair = async () => {
  const j = await join('junior-dentist', 'Junior', 'p-j');
  const peerJoined = once(j.sock, 'peer-joined');
  const sen = await join('senior-doctor', 'Senior', 'p-s');
  return { j, s: sen, peerJoined: await peerJoined };
};

describe('socket join', () => {
  it('room-state has self and participants excluding self; role comes from token', async () => {
    const j = await join('junior-dentist', 'Junior', 'p-j');
    expect(j.state.self).toEqual({ id: 'p-j', name: 'Junior', role: 'junior-dentist' });
    expect(j.state.participants).toEqual([]);
    expect(j.state.iceServers.length).toBeGreaterThan(0);
    const pj = once(j.sock, 'peer-joined');
    const s = await join('senior-doctor', 'Senior', 'p-s');
    expect(s.state.participants.map((p) => p.id)).toEqual(['p-j']);
    const joined = await pj;
    expect(joined).toMatchObject({ id: 'p-s', role: 'senior-doctor', name: 'Senior', socketId: s.sock.id });
  });
  it('forged role in payload is ignored; bad tokens are rejected', async () => {
    const t = await tok('junior-dentist', 'J2', 'p-x');
    const mismatch = await joinAs(ctx.url, 'CASE-ZZZZZZ', t).catch((e) => e);
    expect(mismatch.message).toBe('UNAUTHORIZED');
    const garbage = await joinAs(ctx.url, roomId, 'garbage').catch((e) => e);
    expect(garbage.message).toBe('UNAUTHORIZED');
    const invite = (await ctx.app.tokens.signInvite({ roomId })).token;
    expect((await joinAs(ctx.url, roomId, invite).catch((e) => e)).message).toBe('UNAUTHORIZED');
    const s = await joinAs(ctx.url, roomId, await tok('senior-doctor', 'S', 'p-s'), { role: 'junior-dentist', id: 'p-j' });
    expect(s.state.self.role).toBe('senior-doctor');
    expect(s.state.self.id).toBe('p-s');
  });
  it('ROOM_FULL for a second senior (and second junior)', async () => {
    await join('senior-doctor', 'S1', 'p-s1');
    const e = await join('senior-doctor', 'S2', 'p-s2').catch((x) => x);
    expect(e.message).toBe('ROOM_FULL');
    await join('junior-dentist', 'J1', 'p-j1');
    expect((await join('junior-dentist', 'J2', 'p-j2').catch((x) => x)).message).toBe('ROOM_FULL');
  });
  it('re-join with same sub replaces old session and bumps streamEpoch', async () => {
    const j = await join('junior-dentist', 'J', 'p-j');
    const joinedEvents = collect(j.sock, 'peer-joined');
    const s1 = await join('senior-doctor', 'S', 'p-s');
    const s1id = s1.sock.id;
    const warn = once(s1.sock, 'room-warning');
    const disc = once(s1.sock, 'disconnect');
    const peerLeft = once(j.sock, 'peer-left');
    const s2 = await join('senior-doctor', 'S', 'p-s');
    expect((await warn).type).toBe('SESSION_REPLACED');
    await disc;
    const left = await peerLeft;
    expect(left).toMatchObject({ participantId: 'p-s', socketId: s1id, streamEpoch: 1 });
    await vi.waitFor(() => expect(joinedEvents).toHaveLength(2));
    const joined = joinedEvents[1];
    expect(joined).toMatchObject({ id: 'p-s', socketId: s2.sock.id, streamEpoch: 2 });
    // old socket's disconnect must not remove the new session
    expect((await ctx.app.store.listParticipants(roomId)).map((p) => p.socketId)).toContain(s2.sock.id);
  });
  it('cleanup on disconnect sends peer-left payload and removes participant', async () => {
    const { j, s } = await pair();
    const pl = once(j.sock, 'peer-left');
    const sid = s.sock.id;
    s.sock.close();
    expect(await pl).toEqual({ socketId: sid, participantId: 'p-s', role: 'senior-doctor', streamEpoch: 1 });
    expect((await ctx.app.store.listParticipants(roomId)).map((p) => p.id)).toEqual(['p-j']);
  });
  it('events before join are ignored', async () => {
    const s = await connect(ctx.url);
    const got = collect(s, 'chat-message');
    s.emit('chat-message', { text: 'hi' });
    await new Promise((r) => setTimeout(r, 200));
    expect(got).toEqual([]);
  });
});

describe('socket relay', () => {
  it('chat is stamped from the session, goes to whole room incl sender, 2000 cap', async () => {
    const { j, s } = await pair();
    const toJ = once(j.sock, 'chat-message');
    const toS = once(s.sock, 'chat-message');
    s.sock.emit('chat-message', { text: 'hello', senderId: 'evil', senderRole: 'junior-dentist', senderName: 'Mallory' });
    for (const m of [await toJ, await toS]) {
      expect(m).toMatchObject({ senderId: 'p-s', senderRole: 'senior-doctor', senderName: 'Senior', text: 'hello' });
      expect(m.id).toBeTruthy();
      expect(typeof m.timestamp).toBe('number');
    }
    const got = collect(j.sock, 'chat-message');
    s.sock.emit('chat-message', { text: 'a'.repeat(2001) });
    s.sock.emit('chat-message', { text: 'a'.repeat(2000) });
    await once(j.sock, 'chat-message');
    expect(got).toHaveLength(1);
    expect(got[0].text).toHaveLength(2000);
  });
  it('mobile-cam cannot chat or draw', async () => {
    const j = await join('junior-dentist', 'J', 'p-j');
    const pe = await ctx.app.store.getPairingEpoch(roomId);
    const m = await join('mobile-cam', 'Mobile', 'm-1', { pe });
    const got = collect(j.sock, 'chat-message');
    m.sock.emit('chat-message', { text: 'x' });
    await expectNone(j.sock, 'telestration-stroke', 150);
    expect(got).toEqual([]);
  });
  it('snapshot-captured relays to peers, never echoes, stamps capturedBy', async () => {
    const { j, s } = await pair();
    const echo = collect(s.sock, 'snapshot-captured');
    const rel = once(j.sock, 'snapshot-captured');
    s.sock.emit('snapshot-captured', { id: 'sn1', feedType: 'intraoral', dataUrl: 'data:image/png;base64,AAAA', originalWidth: 4, originalHeight: 4, timestamp: 1 });
    const got = await rel;
    expect(got).toMatchObject({ id: 'sn1', capturedBy: { id: 'p-s', role: 'senior-doctor', name: 'Senior' } });
    await new Promise((r) => setTimeout(r, 150));
    expect(echo).toEqual([]);
  });
  it('snapshot over 10MB is rejected', async () => {
    const { j, s } = await pair();
    const got = collect(j.sock, 'snapshot-captured');
    s.sock.emit('snapshot-captured', { id: 'big', feedType: 'intraoral', dataUrl: 'data:image/png;base64,' + 'A'.repeat(10_600_000), originalWidth: 4, originalHeight: 4, timestamp: 1 });
    await new Promise((r) => setTimeout(r, 600));
    expect(got).toEqual([]);
  });
  it('request-hardware-snapshot only from senior', async () => {
    const { j, s } = await pair();
    const fromJunior = collect(s.sock, 'request-hardware-snapshot');
    j.sock.emit('request-hardware-snapshot', { feedType: 'intraoral' });
    const req = once(j.sock, 'request-hardware-snapshot');
    s.sock.emit('request-hardware-snapshot', { feedType: 'mobile' });
    const got = await req;
    expect(got).toMatchObject({ feedType: 'mobile', requestedBy: { id: 'p-s', role: 'senior-doctor', socketId: s.sock.id } });
    expect(fromJunior).toEqual([]);
  });
  it('signal relays to in-room target with sender stamp; outside-room target dropped', async () => {
    const { j, s } = await pair();
    const rel = once(s.sock, 'signal');
    j.sock.emit('signal', { targetPeerId: s.sock.id, signal: { type: 'offer', sdp: 'v=0' }, streamType: 'intraoral' });
    expect(await rel).toMatchObject({ senderPeerId: j.sock.id, senderId: 'p-j', senderRole: 'junior-dentist', senderStreamEpoch: 1, signal: { type: 'offer' }, streamType: 'intraoral' });
    // outsider in another room
    const otherRoom = newRoomId();
    const out = await joinAs(ctx.url, otherRoom, (await ctx.app.tokens.signRoom({ roomId: otherRoom, role: 'junior-dentist', name: 'O', sub: 'p-o' })).token);
    const leaked = collect(out.sock, 'signal');
    j.sock.emit('signal', { targetPeerId: out.sock.id, signal: { type: 'offer', sdp: 'v=0' } });
    await new Promise((r) => setTimeout(r, 250));
    expect(leaked).toEqual([]);
  });
  it('strokes are stamped with author from session', async () => {
    const { j, s } = await pair();
    const p = once(j.sock, 'telestration-stroke');
    s.sock.emit('telestration-stroke', { id: 'st', tool: 'pen', color: '#f00', width: 2, points: [{ x: 0, y: 0 }], feedType: 'intraoral', timestamp: 1, authorId: 'evil', authorRole: 'junior-dentist' });
    expect(await p).toMatchObject({ authorId: 'p-s', authorRole: 'senior-doctor', authorName: 'Senior' });
  });
});

describe('recording state', () => {
  it('relays start with startedById; only starter can stop; starter disconnect clears', async () => {
    const { j, s } = await pair();
    const started = once(s.sock, 'recording-state-changed');
    j.sock.emit('recording-state-changed', { isRecording: true, mode: 'pip' });
    expect(await started).toMatchObject({ isRecording: true, startedById: 'p-j', startedBy: 'Junior', mode: 'pip' });
    expect((await ctx.app.store.getRecording(roomId)).startedById).toBe('p-j');

    const hijack = collect(j.sock, 'recording-state-changed');
    s.sock.emit('recording-state-changed', { isRecording: false, mode: 'pip' });
    await new Promise((r) => setTimeout(r, 200));
    expect(hijack).toEqual([]);
    expect((await ctx.app.store.getRecording(roomId)).isRecording).toBe(true);

    // starter disconnect clears
    const cleared = once(s.sock, 'recording-state-changed');
    j.sock.close();
    expect(await cleared).toMatchObject({ isRecording: false, isPaused: false });
    expect(await ctx.app.store.getRecording(roomId)).toBeNull();
  });
  it('starter can stop', async () => {
    const { j, s } = await pair();
    j.sock.emit('recording-state-changed', { isRecording: true, mode: 'raw' });
    await once(s.sock, 'recording-state-changed');
    const stop = once(s.sock, 'recording-state-changed');
    j.sock.emit('recording-state-changed', { isRecording: false, mode: 'raw' });
    expect((await stop).isRecording).toBe(false);
    expect(await ctx.app.store.getRecording(roomId)).toBeNull();
  });
});

describe('pairing revoke', () => {
  it('disconnects mobile socket with pairing-revoked and rejects stale mobile join', async () => {
    const room = (await call('POST', '/api/rooms', { body: { name: 'Host' } })).json;
    const gen = (await call('POST', `/api/rooms/${room.roomId}/pairing`, { token: room.token })).json;
    const red = (await call('POST', `/api/rooms/${room.roomId}/pairing/redeem`, { body: { pairingToken: gen.pairingToken } })).json;
    const host = await joinAs(ctx.url, room.roomId, room.token);
    const mob = await joinAs(ctx.url, room.roomId, red.token);
    expect(host.state.participants).toEqual([]);
    const revoked = once(mob.sock, 'pairing-revoked');
    const disc = once(mob.sock, 'disconnect');
    const hostSees = once(host.sock, 'peer-left');
    expect((await call('POST', `/api/rooms/${room.roomId}/pairing/revoke`, { token: room.token })).status).toBe(200);
    expect(await revoked).toEqual({ roomId: room.roomId });
    await disc;
    expect((await hostSees).role).toBe('mobile-cam');
    const again = await joinAs(ctx.url, room.roomId, red.token).catch((e) => e);
    expect(again.message).toBe('REVOKED');
  });
});
