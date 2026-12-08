import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

document.documentElement.style.setProperty('--bg-grad-img', `url("${import.meta.env.BASE_URL}illust/bg-gradient.webp")`);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
