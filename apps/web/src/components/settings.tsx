'use client';

import { GearSixIcon } from '@phosphor-icons/react';
import { useTheme } from 'next-themes';
import { useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { Switch } from '@/components/ui/switch';

const KEY = 'krikbuzz:announce-all';
const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useAnnounceAll = () => useSyncExternalStore(subscribe, read, () => false);

function setAnnounceAll(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    // Private mode: the choice simply does not stick.
  }
  listeners.forEach((listener) => {
    listener();
  });
}

function Row({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className="flex min-h-12 items-center justify-between gap-4">
      <span>{label}</span>
      <Switch checked={checked} onCheckedChange={onChange} />
    </label>
  );
}

export function Settings() {
  const { resolvedTheme, setTheme } = useTheme();
  const announceAll = useAnnounceAll();
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="ghost" size="icon" className="size-11" aria-label="Settings">
          <GearSixIcon className="size-6" />
        </Button>
      </SheetTrigger>
      <SheetContent side="bottom" className="mx-auto max-w-md rounded-t-2xl">
        <SheetHeader>
          <SheetTitle>Settings</SheetTitle>
          <SheetDescription>Saved on this device.</SheetDescription>
        </SheetHeader>
        <div className="px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
          <Row
            label="Dark theme"
            checked={resolvedTheme === 'dark'}
            onChange={(on) => {
              setTheme(on ? 'dark' : 'light');
            }}
          />
          <Row label="Screen reader: read every ball" checked={announceAll} onChange={setAnnounceAll} />
        </div>
      </SheetContent>
    </Sheet>
  );
}
