/** Palette values live in themes.css; metadata and selection stay in this UI-only registry. */
export const themes = [
  { id: 'aurora-mint', name: 'Aurora Mint', mode: 'light', description: 'Ocean Aurora · 清透海洋' },
  { id: 'lavender-night', name: 'Lavender Night', mode: 'dark', description: '静谧紫蓝 · 深夜沉浸' },
  { id: 'sage-sand', name: 'Sage Sand', mode: 'light', description: '自然鼠尾草 · 柔和舒适' },
  { id: 'sunset-coral', name: 'Sunset Coral', mode: 'light', description: '温暖珊瑚 · 轻盈活力' },
] as const;

export type ThemeId = (typeof themes)[number]['id'];

/** Frontend default; existing saved preferences take precedence. */
export const themeConfig = { defaultTheme: 'aurora-mint' as ThemeId };
export const THEME_STORAGE_KEY = 'personal-os.ui-theme.v1';

export function isThemeId(value: unknown): value is ThemeId {
  return themes.some((theme) => theme.id === value);
}
