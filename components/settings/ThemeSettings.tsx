'use client';

import { themes } from '@/lib/theme/themes';
import { useTheme } from '@/lib/theme/theme-store';

export function ThemeSettings() {
  const { themeId, setTheme, persistent } = useTheme();
  return <section className="theme-settings" aria-label="外观主题">
    <div><h2>外观主题</h2><p>选择适合此刻的配色，立即应用到整个界面。</p></div>
    <fieldset className="theme-options" aria-label="主题预设">
      {themes.map((theme) => <button key={theme.id} type="button" className="theme-option"
        data-theme={theme.id} aria-pressed={themeId === theme.id} onClick={() => setTheme(theme.id)}>
        <span className="theme-preview" aria-hidden="true"><i /><span><b /><b /><b /></span></span>
        <span className="theme-option-label"><strong>{theme.name}</strong><small>{theme.description}</small></span>
        <span className="theme-selection" aria-hidden="true">{themeId === theme.id ? '✓' : ''}</span>
      </button>)}
    </fieldset>
    <output className="theme-storage-status">{persistent ? '主题仅保存在此设备，下次打开时自动恢复。' : '当前设备无法保存偏好，主题已应用；关闭后将恢复默认主题。'}</output>
  </section>;
}
