import { create } from 'zustand';

/**
 * Brief, non-blocking notices ("Saved", "Merged 3 shots") — instead of
 * `alert()`, which stops everything until someone clicks OK.
 */

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface Toast {
  id: number;
  text: string;
  tone: 'info' | 'good' | 'bad';
  action?: ToastAction;
}

interface ToastState {
  toasts: Toast[];
}

export const useToastStore = create<ToastState>(() => ({ toasts: [] }));

let nextId = 1;

export function dismissToast(id: number) {
  useToastStore.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

export function toast(text: string, tone: Toast['tone'] = 'info', ms = 4000, action?: ToastAction) {
  const id = nextId++;
  useToastStore.setState((s) => ({ toasts: [...s.toasts, { id, text, tone, action }] }));
  setTimeout(() => dismissToast(id), ms);
}
