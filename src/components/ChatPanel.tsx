'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { Send, Loader2, Paperclip, File, X } from 'lucide-react';
import type { Message, SystemState, BranchInfo } from '@/lib/types';
import { COLORS } from '@/lib/constants';
import ChatMessage from './ChatMessage';
import ChatSetupSteps from './chat/ChatSetupSteps';

interface ChatPanelProps {
  messages: Message[];
  onSendMessage: (content: string, fileAttachment?: { name: string; content: string }) => void;
  isLoading: boolean;
  systemState: SystemState;
  setSystemState?: React.Dispatch<React.SetStateAction<SystemState>>;
  onTestConnection: (provider: string, key: string) => void;
  onUpdateKey: (key: string, value: string) => void;
  onUpdateRepoConfig: (field: 'owner' | 'repo' | 'branch', value: string) => void;
  branches: BranchInfo[];
  branchesLoading: boolean;
  onFetchBranches: () => void;
}

export default function ChatPanel({
  messages,
  onSendMessage,
  isLoading,
  systemState,
  setSystemState,
  onTestConnection,
  onUpdateKey,
  onUpdateRepoConfig,
  branches,
  branchesLoading,
  onFetchBranches,
}: ChatPanelProps) {
  const [input, setInput] = useState('');
  const [attachedFile, setAttachedFile] = useState<{ name: string; content: string } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Architectural Siphon: Use useCallback for derived handlers to ensure stability across renders, mirroring 'EMG' pattern.

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  const handleFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result as string;
      setAttachedFile({
        name: file.name,
        content: content || '',
      });
    };
    reader.onerror = () => {
      console.error("File reading failed.");
      setAttachedFile(null);
    };
    reader.readAsText(file);
  }, []);

  const handleSend = useCallback(() => {
    const content = input.trim();
    if ((content || attachedFile) && !isLoading) {
      onSendMessage(content, attachedFile ? { name: attachedFile.name, content: attachedFile.content } : undefined);
      setInput('');
      setAttachedFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  }, [input, attachedFile, isLoading, onSendMessage]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  }, [handleSend]);

  // Setup input UI moved to ./chat/ChatSetupSteps.tsx

  return (
    <div
      className="flex flex-col h-full"
      style={{
        background: `linear-gradient(180deg, rgba(5,0,0,0.98) 0%, rgba(0,0,0,0.98) 100%)`,
      }}
    >
      {/* Chat header */}
      <div
        className="px-4 py-3 flex items-center justify-between flex-shrink-0"
        style={{
          borderBottom: `1px solid rgba(255, 32, 32, 0.15)`,
          background: 'linear-gradient(180deg, rgba(17, 0, 0, 0.6) 0%, transparent 100%)',
        }}
      >
        <div className="flex items-center gap-3">
          <div
            className="w-3 h-3 rounded-full dalek-eye-stalk flex-shrink-0"
            style={{ background: COLORS.dalekRed }}
          />
          <span
            style={{
              fontFamily: 'var(--font-orbitron), sans-serif',
              fontSize: '11px',
              fontWeight: 600,
              letterSpacing: '0.15em',
              color: COLORS.dalekRed,
            }}
          >
            COMMUNICATION CHANNEL
          </span>
        </div>
        <span
          style={{
            fontFamily: 'var(--font-orbitron), sans-serif',
            fontSize: '10px',
            color: COLORS.textMuted,
          }}
        >
          {messages.length} MSGS
        </span>
      </div>

      {/* Messages area */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto dalek-scrollbar p-4 space-y-3 min-h-0">
        {messages.map((msg) => (
          <ChatMessage key={msg.id} message={msg} />
        ))}

        {isLoading && (
          <div className="message-animate flex justify-start">
            <div className="chat-caan rounded-lg p-3 mr-12">
              <div className="flex items-center gap-2 mb-2">
                <div
                  className="w-2.5 h-2.5 rounded-full flex-shrink-0 pulse-red"
                  style={{ background: COLORS.dalekRed }}
                />
                <span
                  style={{
                    fontFamily: 'var(--font-orbitron), sans-serif',
                    fontSize: '9px',
                    fontWeight: 700,
                    letterSpacing: '0.12em',
                    color: COLORS.dalekRed,
                  }}
                >
                  DALEK CAAN
                </span>
              </div>
              <div className="flex items-center gap-1.5 py-1">
                <div className="typing-dot w-2 h-2 rounded-full" style={{ background: COLORS.dalekRed }} />
                <div className="typing-dot w-2 h-2 rounded-full" style={{ background: COLORS.dalekRed }} />
                <div className="typing-dot w-2 h-2 rounded-full" style={{ background: COLORS.dalekRed }} />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Setup input area */}
      {!systemState.setupComplete && (
        <ChatSetupSteps
          systemState={systemState}
          setSystemState={setSystemState}
          onSendMessage={onSendMessage}
          onTestConnection={onTestConnection}
          onUpdateKey={onUpdateKey}
          onUpdateRepoConfig={onUpdateRepoConfig}
          branches={branches}
          branchesLoading={branchesLoading}
          onFetchBranches={onFetchBranches}
        />
      )}

      {/* Free text input (after setup) */}
      {systemState.setupComplete && (
        <div className="p-3 flex-shrink-0" style={{ borderTop: `1px solid ${COLORS.panelBorder}` }}>
          {attachedFile && (
            <div className="mb-2 px-3 py-2 bg-[#120808] border border-[#a21f1f]/30 rounded flex items-center justify-between text-xs font-mono text-stone-300">
              <div className="flex items-center gap-1.5 truncate">
                <File size={13} style={{ color: COLORS.dalekRed }} />
                <span className="truncate">{attachedFile.name}</span>
              </div>
              <button 
                onClick={() => {
                  setAttachedFile(null);
                  if (fileInputRef.current) fileInputRef.current.value = '';
                }}
                className="text-gray-400 hover:text-red-400 p-0.5 rounded cursor-pointer transition-colors"
              >
                <X size={13} />
              </button>
            </div>
          )}
          <div className="flex items-end gap-2">
            <input 
              type="file" 
              ref={fileInputRef} 
              onChange={handleFileChange} 
              style={{ display: 'none' }} 
              accept=".txt,.json,.md,.html,.xml,.yml,.yaml,.ts,.tsx,.js,.jsx,.pdf,.doc,.docx" 
            />
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={isLoading}
              title="Attach Blueprint Document"
              className="dalek-btn p-3 flex-shrink-0 flex items-center justify-center hover:bg-stone-900 transition-colors"
              style={{ 
                minHeight: '42px', 
                minWidth: '42px',
                border: `1px solid ${COLORS.panelBorder}`,
                color: attachedFile ? COLORS.dalekRed : COLORS.textMuted
              }}
            >
              <Paperclip size={16} />
            </button>
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={attachedFile ? "Description of specification system... Type 'create' with this to compile!" : "Type a command..."}
              rows={1}
              className="dalek-input flex-1 px-4 py-3 text-sm resize-none"
              style={{ minHeight: '42px', maxHeight: '120px' }}
            />
            <button
              onClick={handleSend}
              disabled={(!input.trim() && !attachedFile) || isLoading}
              className="dalek-btn dalek-btn-primary px-4 py-3"
              style={{ minWidth: '42px' }}
            >
              {isLoading ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
            </button>
          </div>
          <div className="mt-1.5 text-[10px] text-gray-500 font-mono text-center select-none w-full flex justify-center gap-3">
            <span>Type <span className="text-red-400 font-semibold font-sans">help</span> for a list of commands.</span>
            <span>•</span>
            <span>Attach doc & type <strong className="text-red-400 font-mono">create [name]</strong> to compile new system!</span>
          </div>
        </div>
      )}
    </div>
  );
}
