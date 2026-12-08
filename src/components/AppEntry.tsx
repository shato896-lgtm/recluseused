import { StrictMode, useEffect } from 'react';
import App from '../App';

export function AppEntry() {
  useEffect(() => {
    const bgUrl = new URL(`${import.meta.env.BASE_URL}illust/bg-gradient.webp`, window.location.href).href;
    document.documentElement.style.setProperty('--bg-grad-img', `url("${bgUrl}")`);
  }, []);

  return (
    <StrictMode>
      <App />
    </StrictMode>
  );
}
