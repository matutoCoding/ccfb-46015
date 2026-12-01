import { useEffect, useState } from 'react';

let toastId = 0;

export function toast(message: string, duration = 2400): void {
  const id = ++toastId;
  window.dispatchEvent(new CustomEvent('app-toast', { detail: { id, message, duration } }));
}

export function ToastHost(): JSX.Element {
  const [item, setItem] = useState<{ id: number; message: string } | null>(null);
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail as { id: number; message: string; duration: number };
      setItem({ id: detail.id, message: detail.message });
      window.setTimeout(() => {
        setItem((cur) => (cur && cur.id === detail.id ? null : cur));
      }, detail.duration);
    };
    window.addEventListener('app-toast', handler);
    return () => window.removeEventListener('app-toast', handler);
  }, []);
  if (!item) return <></>;
  return <div className="toast">{item.message}</div>;
}
