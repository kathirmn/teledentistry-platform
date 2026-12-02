'use client';

import React from 'react';
import { PanelRightClose } from 'lucide-react';
import type { DockTab } from '@/components/communication/SessionHeader';

export interface WorkspaceDockProps {
  isOpen: boolean;
  activeTab: DockTab;
  onSelectTab: (tab: DockTab) => void;
  onClose: () => void;
  snapshotCount: number;
  unreadChatCount: number;
  /** Kept mounted in DOM (hidden via CSS) so secondary <video> streams never unmount or flicker. */
  feedsContent: React.ReactNode;
  caseContent: React.ReactNode;
  chatContent: React.ReactNode;
}

const TITLES: Record<DockTab, string> = {
  feeds: 'Camera Feeds',
  case: 'Case Documentation',
  chat: 'Clinical Chat',
};

export function WorkspaceDock({
  isOpen,
  activeTab,
  onClose,
  feedsContent,
  caseContent,
  chatContent,
}: WorkspaceDockProps) {
  if (!isOpen) return null;

  return (
    <aside
      aria-label="Clinical workspace dock"
      className="animate-dockIn fixed inset-y-[52px] right-0 z-40 w-[340px] max-w-[92vw] lg:static lg:inset-auto lg:z-auto lg:w-[360px] bg-surface border-l border-line flex flex-col shrink-0 shadow-2xl lg:shadow-none"
    >
      {/* Slim 44px Panel Header (SessionHeader holds the single Feeds | Case | Chat switcher) */}
      <div className="h-11 shrink-0 px-3.5 border-b border-line flex items-center justify-between bg-canvas/40">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-fg-muted">{TITLES[activeTab]}</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close workspace dock"
          title="Collapse panel"
          className="h-8 w-8 rounded-lg text-fg-muted hover:text-fg hover:bg-elevated inline-flex items-center justify-center transition-all duration-150 active:scale-[0.97] cursor-pointer"
        >
          <PanelRightClose className="w-4 h-4" aria-hidden />
        </button>
      </div>

      {/* Panels: Feeds stays mounted (hidden via CSS) to preserve WebRTC <video> srcObject bindings */}
      <div className="flex-1 min-h-0 relative flex flex-col">
        <div
          role="tabpanel"
          aria-label="Secondary Feeds"
          className={activeTab === 'feeds' ? 'flex-1 min-h-0 overflow-y-auto p-3 space-y-2.5' : 'hidden'}
        >
          {feedsContent}
        </div>

        {activeTab === 'case' && (
          <div role="tabpanel" aria-label="Case Documentation" className="flex-1 min-h-0 flex flex-col">
            {caseContent}
          </div>
        )}

        {activeTab === 'chat' && (
          <div role="tabpanel" aria-label="Clinical Chat" className="flex-1 min-h-0 flex flex-col">
            {chatContent}
          </div>
        )}
      </div>
    </aside>
  );
}
