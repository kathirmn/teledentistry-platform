'use client';

import React, { useState, useRef, useEffect, useCallback, useLayoutEffect } from 'react';
import { m as motion } from 'framer-motion';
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
  currentUserId?: string;
  /** When true, renders directly inside WorkspaceDock without floating fixed positioning. */
  embedded?: boolean;
  /** Strictly read-only observer mode: hides the message composer. */
  readOnly?: boolean;
}

const ROLE_BADGES: Record<ParticipantRole, { label: string; color: string }> = {
  'senior-doctor': { label: 'Specialist', color: 'bg-accent-soft text-accent-soft-fg border-accent/40' },
  'junior-dentist': { label: 'Clinician', color: 'bg-warning-soft text-warning border-warning/40' },
  'mobile-cam': { label: 'Mobile', color: 'bg-elevated text-fg-muted border-line' },
};

export function InCallChat({
  messages,
  onSendMessage,
  isOpen,
  onClose,
  currentUserId,
  embedded = false,
  readOnly = false,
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

  useLayoutEffect(() => {
    if (isOpen || embedded) scrollToBottom();
  }, [isOpen, embedded, scrollToBottom]);

  useEffect(() => {
    if (!isOpen && !embedded) return;
    const grew = messages.length > prevCountRef.current;
    prevCountRef.current = messages.length;
    if (!grew) return;
    const last = messages[messages.length - 1];
    const mine = !!currentUserId && last?.senderId === currentUserId;
    if (stickRef.current || mine) scrollToBottom();
    else setHasNewBelow(true);
  }, [messages, isOpen, embedded, currentUserId, scrollToBottom]);

  if (!isOpen && !embedded) return null;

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

  const panel = (
    <div
      role="complementary"
      aria-label="Clinical chat"
      className={
        embedded
          ? 'flex-1 min-h-0 flex flex-col bg-surface text-fg'
          : 'fixed bottom-20 right-4 z-40 w-80 sm:w-96 h-[450px] bg-surface border border-line rounded-2xl shadow-2xl flex flex-col overflow-hidden animate-fadeIn text-fg'
      }
    >
      {!embedded && (
        <div className="flex items-center justify-between px-4 py-3 bg-canvas border-b border-line">
          <div className="flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-accent" aria-hidden="true" />
            <h3 className="text-xs font-bold text-fg tracking-wide uppercase">Clinical Chat</h3>
            <span className="text-xs text-fg-muted font-mono clinical-nums" aria-label={`${messages.length} messages`}>
              ({messages.length})
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close chat"
            className="p-1.5 rounded-lg text-fg-muted hover:text-fg hover:bg-elevated transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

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
            <div className="h-full flex flex-col items-center justify-center text-fg-muted text-center p-4">
              <MessageSquare className="w-8 h-8 mb-2 text-fg-subtle" aria-hidden="true" />
              <p className="text-sm font-medium text-fg">No messages yet</p>
              <p className="text-xs text-fg-muted mt-0.5">Send a clinical note or diagnosis comment</p>
            </div>
          ) : (
            messages.map((m) => {
              const badge = ROLE_BADGES[m.senderRole] ?? ROLE_BADGES['mobile-cam'];
              const mine = !!currentUserId && m.senderId === currentUserId;
              return (
                <motion.div
                  key={m.id}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                  className="space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className={`font-semibold text-xs truncate ${mine ? 'text-accent' : 'text-fg'}`}>{m.senderName}</span>
                      <span className={`text-[11px] px-1.5 py-0.5 rounded border font-medium shrink-0 ${badge.color}`}>
                        {badge.label}
                      </span>
                    </div>
                    <time className="text-[11px] text-fg-subtle font-mono clinical-nums shrink-0">
                      {new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </time>
                  </div>
                  <div className="p-2.5 rounded-xl bg-elevated border border-line text-fg text-xs break-words leading-relaxed">
                    {m.text}
                  </div>
                </motion.div>
              );
            })
          )}
        </div>

        {hasNewBelow && (
          <button
            type="button"
            onClick={scrollToBottom}
            className="absolute bottom-2 left-1/2 -translate-x-1/2 flex items-center gap-1 px-3 py-1 rounded-full bg-accent text-accent-fg text-xs font-semibold shadow-lg cursor-pointer"
          >
            <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" /> New message
          </button>
        )}
      </div>

      {!readOnly && (
        <form onSubmit={handleSend} className="p-3 bg-surface border-t border-line flex items-end gap-2">
          <div className="flex-1 min-w-0">
            <textarea
              rows={1}
              value={inputText}
              maxLength={CHAT_MAX_LENGTH}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Write a clinical note..."
              aria-label="Message as clinician"
              className="w-full min-h-[40px] max-h-24 bg-canvas border border-line rounded-xl px-3 py-2 text-xs text-fg placeholder:text-fg-subtle focus:outline-none focus:border-accent resize-none"
            />
            <div className="flex items-center justify-between mt-1 px-0.5">
              <span className="text-[11px] text-fg-subtle">Enter to send</span>
              {remaining < 200 && <span className="text-[11px] text-fg-subtle font-mono clinical-nums">{remaining} left</span>}
            </div>
          </div>
          <button
            type="submit"
            aria-label="Send message"
            disabled={!inputText.trim()}
            className="h-10 w-10 rounded-xl bg-accent hover:bg-accent-hover disabled:opacity-40 text-accent-fg inline-flex items-center justify-center transition cursor-pointer shrink-0"
          >
            <Send className="w-4 h-4" aria-hidden="true" />
          </button>
        </form>
      )}
    </div>
  );

  return panel;
}
