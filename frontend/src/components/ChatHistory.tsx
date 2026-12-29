import React, { useState } from 'react'
import { MessageSquare, Plus, Trash2 } from 'lucide-react'
import { ChatSummary } from '../types.ts'

interface ChatHistoryProps {
  chats: ChatSummary[]
  error: string | null
  openChatUid: string | null
  onOpen: (chatUid: string) => Promise<void>
  onDelete: (chatUid: string) => Promise<void>
  onNew: () => void
}

function describeTime(iso: string): string {
  const date = new Date(iso)
  const isToday = date.toDateString() === new Date().toDateString()
  return date.toLocaleString(undefined, isToday ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short' })
}

export const ChatHistory: React.FC<ChatHistoryProps> = ({ chats, error, openChatUid, onOpen, onDelete, onNew }) => {
  const [failure, setFailure] = useState<string | null>(null)
  const attempt = async (action: Promise<void>) => {
    setFailure(null)
    await action.catch((reason: unknown) => setFailure(reason instanceof Error ? reason.message : String(reason)))
  }
  const problem = failure ?? error

  return (
    <div className="panel" style={{ height: '100%' }}>
      <div className="panel-header" style={{ padding: '10px 14px' }}>
        <h2 style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.875rem', fontWeight: 700 }}>
          <MessageSquare style={{ width: 15, height: 15, color: 'var(--accent-primary)' }} /> Chats
        </h2>
        <button type="button" onClick={onNew} className="btn-ghost" style={{ padding: '4px 6px' }} aria-label="New chat" title="New chat">
          <Plus style={{ width: 15, height: 15 }} />
        </button>
      </div>
      {problem && <p role="alert" style={{ padding: '8px 14px', fontSize: '0.8125rem', color: 'var(--accent-rose)' }}>{problem}</p>}
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '8px' }}>
        {chats.length === 0 && !problem && (
          <p style={{ padding: '10px 8px', fontSize: '0.8125rem', color: 'var(--text-muted)' }}>Your questions in this project are kept here.</p>
        )}
        {chats.map((chat) => (
          <div key={chat.chat_uid} className={`chat-row ${chat.chat_uid === openChatUid ? 'open' : ''}`}>
            <button
              type="button"
              onClick={() => attempt(onOpen(chat.chat_uid))}
              aria-current={chat.chat_uid === openChatUid}
              title={chat.title}
              className="chat-open"
            >
              <span className="chat-title">{chat.title}</span>
              <span className="chat-time">{describeTime(chat.updated_at)}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (window.confirm(`Delete the chat "${chat.title}"? This cannot be undone.`)) attempt(onDelete(chat.chat_uid))
              }}
              className="btn-ghost"
              style={{ padding: '4px' }}
              aria-label={`Delete chat: ${chat.title}`}
            >
              <Trash2 style={{ width: 13, height: 13 }} />
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}
