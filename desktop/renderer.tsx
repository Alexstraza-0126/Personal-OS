import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import Home from '../app/page';
import '../app/globals.css';
import '../lib/theme/theme-init';

const root = document.getElementById('root');

if (!root) throw new Error('找不到应用挂载节点');

createRoot(root).render(
  <StrictMode>
    <Home />
  </StrictMode>,
);
