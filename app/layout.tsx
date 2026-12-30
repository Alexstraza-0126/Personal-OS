import type { Metadata } from 'next';
import './globals.css';
import { BrowserContent } from './browser-content';
import { ThemeBootstrap } from '@/lib/theme/ThemeBootstrap';

export const metadata: Metadata = {
  title: 'persona · 个人时间与专注',
  description: '用 persona 安排课程与任务，记录专注时间，整理学习资料。',
  icons: { icon: '/favicon.svg' },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body>
        <ThemeBootstrap />
        <BrowserContent>{children}</BrowserContent>
      </body>
    </html>
  );
}
