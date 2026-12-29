import type { ReactNode } from 'react';

const prompts = [
  { title: '安排一天', text: '帮我整理今天要完成的事。' },
  { title: '留出专注时间', text: '帮我找一段适合复习的空闲时间。' },
];

export function AiEmptyState({ onPromptSelect, suggestionPreview }: { onPromptSelect: (promptText: string) => void; suggestionPreview?: ReactNode }) {
  return (
    <section className="ai-empty-state" aria-labelledby="ai-empty-title">
      <div className="ai-empty-content">
        <h2 id="ai-empty-title">你好，今天想安排些什么？</h2>
        <p className="ai-empty-description">告诉 persona 你的计划，我可以帮你梳理任务、寻找空闲时段，并整理成可编辑的日程草案，供你核对确认。</p>
        {suggestionPreview}
        <div className="ai-empty-prompts">
          <p className="ai-empty-prompts-label">点击卡片填入输入框，确认后发送</p>
          <ul className="ai-empty-prompt-list">
            {prompts.map((prompt) => (
              <li key={prompt.title}>
                <button type="button" className="ai-empty-prompt-card" onClick={() => onPromptSelect(prompt.text)}>
                  <span className="ai-empty-prompt-title"><span>{prompt.title}</span><span className="ai-empty-prompt-arrow" aria-hidden="true">→</span></span>
                  <span className="ai-empty-prompt-text">{prompt.text}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
