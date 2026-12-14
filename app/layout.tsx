import type { Metadata } from 'next';
import './globals.css';
import { ThemeBootstrap } from '@/lib/theme/ThemeBootstrap';

export const metadata: Metadata = {
  title: '汐刻 · 个人时间与专注',
  description: '为大学生活设计的 AI 日程与随机决策工具',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body><ThemeBootstrap />{children}</body>
    </html>
  );
}
