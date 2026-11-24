import { useState } from 'react';
import { signIn, signOut } from '../api/client.ts';
import { Problem, useAction } from '../components/pieces.tsx';
import { APP_NAME } from '../name.ts';

export function SignIn({ notice }: { notice: string | null }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { busy, error, go } = useAction();
  return (
    <main className="card sign-in">
      <h1>{APP_NAME} Admin</h1>
      <p className="muted">Only the owner can sign in.</p>
      {notice !== null && <p className="banner">{notice}</p>}
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void go(() => signIn(email.trim(), password));
        }}
      >
        <label className="field">
          <span>Email</span>
          <input
            className="input"
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>
        <label className="field">
          <span>Password</span>
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        <Problem text={error} />
        <button type="submit" className="button button-primary" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </main>
  );
}

/** Signed in, with an account that isn't the owner's. */
export function NotTheOwner({ email }: { email: string }) {
  return (
    <main className="card sign-in">
      <h1>{APP_NAME} Admin</h1>
      <p>
        {email} isn’t the owner’s account, so there’s nothing to see here. If it should be, add it
        to the admins table in the Supabase dashboard’s SQL editor.
      </p>
      <button type="button" className="button" onClick={() => void signOut()}>
        Sign out
      </button>
    </main>
  );
}
