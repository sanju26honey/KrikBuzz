'use client';

import { LoginRequest, SignupRequest } from '@krikbuzz/contracts';
import { type SubmitEvent, useState } from 'react';
import { Button } from '@/components/ui/button';
import { logIn, signUp } from '@/lib/api';
import { setSession } from '@/lib/session';

function Field({ label, ...props }: { label: string } & React.ComponentProps<'input'>) {
  return (
    <label className="block space-y-1 text-sm font-medium">
      <span>{label}</span>
      <input
        required
        className="bg-background border-input focus-visible:ring-ring/50 h-11 w-full rounded-lg border px-3 text-base outline-none focus-visible:ring-[3px]"
        {...props}
      />
    </label>
  );
}

/** `purpose` finishes the heading "Join to …". */
export function SignIn({
  purpose = 'predict',
  offline = false,
  loginOnly = false,
}: {
  purpose?: string;
  offline?: boolean;
  loginOnly?: boolean;
}) {
  const [joining, setJoining] = useState(!loginOnly);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = Object.fromEntries(new FormData(event.currentTarget));
    const parsed = (joining ? SignupRequest : LoginRequest).safeParse(form);
    if (!parsed.success) {
      setError(
        joining ? 'Enter a name, a real email and at least 8 characters.' : 'Enter your email and password.',
      );
      return;
    }
    setBusy(true);
    setError('');
    try {
      setSession(await (joining ? signUp(parsed.data as SignupRequest) : logIn(parsed.data)));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={(e) => {
        void submit(e);
      }}
      noValidate
      className="bg-card space-y-3 rounded-xl border p-3"
    >
      <h2 className="text-lg font-bold">{joining ? `Join to ${purpose}` : 'Sign in'}</h2>
      {joining && <Field label="Name" name="name" autoComplete="nickname" maxLength={40} />}
      <Field label="Email" name="email" type="email" autoComplete="email" />
      <Field
        label="Password"
        name="password"
        type="password"
        autoComplete={joining ? 'new-password' : 'current-password'}
      />
      {offline && <p className="text-muted-foreground text-sm">Signing in needs a connection.</p>}
      {error && (
        <p role="alert" className="text-destructive text-sm font-medium">
          {error}
        </p>
      )}
      <Button type="submit" className="h-11 w-full" disabled={busy || offline}>
        {joining ? 'Create account' : 'Sign in'}
      </Button>
      {!loginOnly && (
        <Button
          type="button"
          variant="link"
          className="h-11 w-full"
          onClick={() => {
            setJoining(!joining);
            setError('');
          }}
        >
          {joining ? 'I already have an account' : 'I need an account'}
        </Button>
      )}
    </form>
  );
}
