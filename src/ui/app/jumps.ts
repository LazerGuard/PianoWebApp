import type { Session, SessionJump } from '../../core/types';

/** Keep the jumps that happened during the session; drop loop restarts (they are not the player's choice). */
export function jumpsForSession(log: { wallMs: number; jump: SessionJump }[], s: Session): SessionJump[] {
  const from = Date.parse(s.startedAt);
  const to = s.endedAt ? Date.parse(s.endedAt) : Date.now();
  const loop = s.settings.loop;
  return log
    .filter((j) => j.wallMs >= from && j.wallMs <= to)
    .map((j) => j.jump)
    .filter((j) => !(loop && j.toMeasure === loop[0] && j.fromMeasure >= loop[0] && j.fromMeasure <= loop[1]));
}
