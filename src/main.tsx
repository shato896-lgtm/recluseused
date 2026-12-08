import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

const bgUrl = new URL(`${import.meta.env.BASE_URL}illust/bg-gradient.webp`, window.location.href).href;
document.documentElement.style.setProperty('--bg-grad-img', `url("${bgUrl}")`);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
