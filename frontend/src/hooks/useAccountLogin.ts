import { useEffect, useRef, useState } from 'react';
import { AuthenticationError, AuthenticationSession } from '../apple/authenticate';
import type { LoginProgress } from '../apple/authenticate';
import type { Cookie } from '../types';

export function useAccountLogin(storeFront?: string) {
  const [challenge, setChallenge] = useState<AuthenticationSession>();
  const [retry, setRetry] = useState<Extract<LoginProgress, { phase: 'retry' }>>();
  const active = useRef<AbortController | null>(null);

  useEffect(() => () => active.current?.abort(), []);

  async function login(email: string, password: string, deviceId: string, cookies?: Cookie[], code?: string) {
    const session = challenge ?? new AuthenticationSession(email, password, deviceId, cookies, storeFront);
    const controller = new AbortController();
    active.current?.abort();
    active.current = controller;

    try {
      const account = await session.authenticate(code, (progress) => {
        setRetry(progress.phase === 'retry' ? progress : undefined);
      }, controller.signal);
      setChallenge(undefined);
      return account;
    } catch (error) {
      controller.signal.throwIfAborted();
      if (error instanceof AuthenticationError) setChallenge(error.codeRequired ? session : undefined);
      throw error;
    } finally {
      if (active.current === controller) {
        active.current = null;
        setRetry(undefined);
      }
    }
  }

  return { login, needsCode: Boolean(challenge), resetChallenge: () => setChallenge(undefined), retry };
}
