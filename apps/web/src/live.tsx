import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { readLiveEvents, type LiveEvent } from "./api";

type Listener = (event: LiveEvent) => void;

interface LiveContext {
  connected: boolean;
  subscribe: (listener: Listener) => () => void;
}

const Ctx = createContext<LiveContext>({ connected: false, subscribe: () => () => {} });

/** Keeps one live connection open for the whole app and reconnects when it drops. */
export function LiveProvider({ children }: { children: ReactNode }) {
  const listeners = useRef(new Set<Listener>());
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;

    const connect = () => {
      readLiveEvents(
        (event) => {
          for (const listener of listeners.current) listener(event);
        },
        controller.signal,
        () => setConnected(true),
      )
        .catch(() => undefined)
        .finally(() => {
          setConnected(false);
          if (!controller.signal.aborted) retry = setTimeout(connect, 3000);
        });
    };
    connect();
    return () => {
      controller.abort();
      clearTimeout(retry);
    };
  }, []);

  const subscribe = (listener: Listener) => {
    listeners.current.add(listener);
    return () => listeners.current.delete(listener);
  };

  return <Ctx.Provider value={{ connected, subscribe }}>{children}</Ctx.Provider>;
}

export function useLive(listener: Listener, deps: unknown[] = []) {
  const { subscribe } = useContext(Ctx);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => subscribe(listener), deps);
}

export function useLiveStatus(): boolean {
  return useContext(Ctx).connected;
}
