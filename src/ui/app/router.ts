// Hash-based routing (#/library, #/practise/<songId>?bar=N, #/progress/<songId>, #/settings, #/photo).
// Hash routes need no server rewrites, so the app works from any sub-path (e.g. GitHub Pages).
import { useEffect, useState } from 'react';

export type Route =
  | { page: 'library' }
  | { page: 'practise'; songId?: string; bar?: number; hands?: 'L' | 'R' | 'both' }
  | { page: 'progress'; songId?: string }
  | { page: 'settings' }
  | { page: 'photo' };

export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#\/?/, '');
  const [path, query = ''] = raw.split('?');
  const parts = path.split('/').filter(Boolean).map((p) => {
    try {
      return decodeURIComponent(p);
    } catch {
      return p;
    }
  });
  const params = new URLSearchParams(query);
  switch (parts[0]) {
    case 'practise':
    case 'practice': {
      const bar = Number(params.get('bar'));
      const hands = params.get('hands');
      return {
        page: 'practise',
        songId: parts[1],
        ...(Number.isInteger(bar) && bar > 0 ? { bar } : {}),
        ...(hands === 'L' || hands === 'R' || hands === 'both' ? { hands } : {}),
      };
    }
    case 'progress':
    case 'tasks':
      return { page: 'progress', songId: parts[1] };
    case 'settings':
      return { page: 'settings' };
    case 'photo':
      return { page: 'photo' };
    default:
      return { page: 'library' };
  }
}

export function routeHref(r: Route): string {
  switch (r.page) {
    case 'practise':
    {
      const q = new URLSearchParams();
      if (r.bar) q.set('bar', String(r.bar));
      if (r.hands) q.set('hands', r.hands);
      const qs = q.toString();
      return `#/practise${r.songId ? `/${encodeURIComponent(r.songId)}` : ''}${qs ? `?${qs}` : ''}`;
    }
    case 'progress':
      return `#/progress${r.songId ? `/${encodeURIComponent(r.songId)}` : ''}`;
    default:
      return `#/${r.page}`;
  }
}

export function navigate(r: Route, replace = false): void {
  const href = routeHref(r);
  if (replace) {
    history.replaceState(null, '', href);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else if (location.hash !== href) {
    location.hash = href;
  }
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseHash(location.hash));
  useEffect(() => {
    const on = () => setRoute(parseHash(location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}
