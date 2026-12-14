'use client';

/* oxlint-disable next/no-img-element -- The desktop avatar is a registered local asset. */
import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import avatar from '../assets/whale-maid/whale-maid-avatar-chibi.png?url';
import './character-motion.css';
import './character.css';

export function useCharacterDisplay() {
  const [ambientEnabled, setAmbient] = useState(true);
  return { ambientEnabled, toggleAmbient: () => setAmbient(value => !value) };
}

export function CharacterDisplayOptions({ ambientEnabled, toggleAmbient, children }: Readonly<{
  ambientEnabled: boolean;
  toggleAmbient: () => void;
  children?: ReactNode;
}>) {
  return <div className="character-view-options">
    <Button variant="outline" aria-label="角色环境光" aria-pressed={ambientEnabled} onClick={toggleAmbient}>环境光</Button>
    {children}
  </div>;
}

export function CharacterAvatar() {
  return <img className="ai-message-avatar" src={avatar} width={32} height={32} alt="" draggable={false} />;
}
