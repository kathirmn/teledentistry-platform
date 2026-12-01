'use client';

import React, { useState, useRef, useEffect, useCallback, useLayoutEffect } from 'react';
import { ChatMessage, ParticipantRole } from '@/lib/webrtc-types';
import { MessageSquare, Send, X, ArrowDown } from 'lucide-react';

export const CHAT_MAX_LENGTH = 2000;
const STICK_THRESHOLD_PX = 48;

interface InCallChatProps {
  messages: ChatMessage[];
  onSendMessage: (text: string) => void;
  isOpen: boolean;
  onClose: () => void;
  currentUserRole: ParticipantRole;
  /** Optional: highlights the user's own messages. */
  currentUserId?: string;
}

const ROLE_BADGES: Record<ParticipantRole, { label: string; color: string }> = {
  'senior-doctor': { label: 'Senior Specialist', color: 'bg-cyan-950/60 text-cyan-300 border-cyan-800' },
  'junior-dentist': { label: 'Junior Clinician', color: 'bg-amber-950/60 text-amber-300 border-amber-800' },
  'mobile-cam': { label: 'Mobile Cam', color: 'bg-purple-950/60 text-purple-300 border-purple-800' },
};

export function InCallChat({
  messages,
  onSendMessage,
  isOpen,
  onClose,
  currentUserRole,
  currentUserId,
}: InCallChatProps) {
  const [inputText, setInputText] = useState('');
  const [hasNewBelow, setHasNewBelow] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const prevCountRef = useRef(0);

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    stickRef.current = true;
    setHasNewBelow(false);
  }, []);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_THRESHOLD_PX;
    stickRef.current = atBottom;
    if (atBottom) setHasNewBelow(false);
  };

  // Jump to bottom whenever the panel (re)opens
  useLayoutEffect(() => {
    if (isOpen) scrollToBottom();
  }, [isOpen, scrollToBottom]);

  // Autoscroll only when the reader is already at the bottom (or sent the message themselves)
  useEffect(() => {
    if (!isOpen) return;
    const grew = messages.length > prevCountRef.current;
    prevCountRef.current = messages.length;
    if (!grew) return;
    const last = messages[messages.length - 1];
    const mine = !!currentUserId && last?.senderId === currentUserId;
    if (stickRef.current || mine) scrollToBottom();
    else setHasNewBelow(true);
  }, [messages, isOpen, currentUserId, scrollToBottom]);

  if (!isOpen) return null;

  const submit = () => {
    const text = inputText.trim().slice(0, CHAT_MAX_LENGTH);
    if (!text) return;
    onSendMessage(text);
    setInputText('');
    stickRef.current = true;
  };

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    submit();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  const remaining = CHAT_MAX_LENGTH - inputText.length;

  return (
    <div
      role="complementary"
      aria-label="Clinical chat"
      className="fixed bottom-16 right-4 z-40 w-80 sm:w-96 h-[450px] bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl flex flex-col overflow-hidden animate-fadeIn text-slate-100"
    >
      <div className="flex items-center justify-between px-4 py-3 bg-slate-950 border-b border-slate-800">
        <div className="flex items-center gap-2">
          <MessageSquare className="w-4 h-4 text-cyan-400" aria-hidden="true" />
          <h3 className="text-sm font-bold text-white tracking-wide uppercase">Clinical Chat</h3>
          <span className="text-xs text-slate-300 font-mono" aria-label={`${messages.length} messages`}>({messages.length})</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close chat"
          className="p-1 rounded text-slate-300 hover:text-white focus-visible:ring-2 focus-visible:ring-cyan-400 transition"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="relative flex-1 min-h-0">
        <div
          ref={scrollRef}
          onScroll={onScroll}
          role="log"
          aria-live="polite"
          aria-label="Chat messages"
          className="h-full overflow-y-auto p-3 space-y-3 text-sm"
        >
          {messages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-slate-400 text-center p-4">
              <MessageSquare className="w-8 h-8 mb-2 opacity-30" aria-hidden="true" />
              <p className="text-sm font-medium">No messages yet</p>
              <p className="text-xs text-slate-400 mt-0.5">Send a quick note or diagnosis comment</p>
            </div>
          ) : (
            messages.map((m) => {
              const badge = ROLE_BADGES[m.senderRole] ?? ROLE_BADGES['mobile-cam'];
              const mine = !!currentUserId && m.senderId === currentUserId;
              return (
                <div key={m.id} className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-semibold text-slate-100 truncate">{mine ? `${m.senderName} (you)` : m.senderName}</span>
                      <span className={`text-xs px-1.5 rounded border font-mono shrink-0 ${badge.color}`}>{badge.label}</span>
                    </div>
                    <time
                      className="text-xs text-slate-400 font-mono shrink-0"
                      dateTime={new Date(m.timestamp).toISOString()}
                    >
                      {new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </time>
                  </div>
                  <div
                    className={`p-2.5 rounded-xl border text-slate-100 text-sm break-words whitespace-pre-wrap leading-relaxed ${
                      mine ? 'bg-cyan-950/40 border-cyan-900/60' : 'bg-slate-950/80 border-slate-800/80'
                    }`}
                  >
                    {m.text}
                  </div>
                </div>
              );
            })
          )}
        </div>
        {hasNewBelow && (
          <button
            type="button"
            onClick={scrollToBottom}
            aria-label="Scroll to newest messages"
            className="absolute bottom-2 left-1/2 -translate-x-1/2 flex items-center gap-1 px-3 py-1 rounded-full bg-cyan-600 text-white text-xs font-semibold shadow-lg focus-visible:ring-2 focus-visible:ring-white"
          >
            <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" /> New messages
          </button>
        )}
      </div>

      <form onSubmit={handleSend} className="p-2.5 bg-slate-950 border-t border-slate-800">
        <div className="flex gap-2 items-end">
          <textarea
            rows={2}
            maxLength={CHAT_MAX_LENGTH}
            placeholder="Type clinical observation... (Enter to send, Shift+Enter for new line)"
            aria-label={`Message as ${ROLE_BADGES[currentUserRole]?.label ?? 'participant'}`}
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            onKeyDown={handleKeyDown}
            className="flex-1 resize-none bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-sm text-white placeholder:text-slate-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
          />
          <button
            type="submit"
            aria-label="Send message"
            disabled={!inputText.trim()}
            className="p-2.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-40 text-white transition shadow focus-visible:ring-2 focus-visible:ring-white"
          >
            <Send className="w-4 h-4" />
          </button>
        </div>
        {remaining < 200 && (
          <p className={`mt-1 text-xs text-right ${remaining < 0 ? 'text-rose-400' : 'text-slate-400'}`} aria-live="polite">
            {remaining} characters left
          </p>
        )}
      </form>
    </div>
  );
}
