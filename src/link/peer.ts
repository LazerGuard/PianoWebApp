// PeerJS set-up. PeerJS's public server only introduces the two devices to each other; the notes then go
// directly between them. No relay (TURN) server is configured, so notes never travel over the internet.
import type { PeerOptions } from 'peerjs';

const PREFIX = 'pianowebapp-';
export const peerIdOf = (code: string) => `${PREFIX}${code}`;

/** VITE_PEER_SERVER=host:port uses another PeerServer (for local tests). */
export function peerOptions(): PeerOptions {
  const own = import.meta.env.VITE_PEER_SERVER as string | undefined;
  const [host, port] = own?.split(':') ?? [];
  return {
    debug: 0,
    config: { iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }] },
    ...(host ? { host, port: Number(port), path: '/', secure: false } : {}),
  };
}

export const loadPeer = async () => (await import('peerjs')).Peer;
