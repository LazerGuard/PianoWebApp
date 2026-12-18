// Hash-based routing (#/library, #/practise/<songId>?bar=N, #/progress/<songId>, #/settings, #/photo).
// Hash routes need no server rewrites, so the app works from any sub-path (e.g. GitHub Pages).
import { useEffect, useState } from 'react';

export type Route =
  | { page: 'library' }
  | { page: 'practise'; songId?: string; bar?: number }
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
      return { page: 'practise', songId: parts[1], ...(Number.isInteger(bar) && bar > 0 ? { bar } : {}) };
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
      return `#/practise${r.songId ? `/${encodeURIComponent(r.songId)}` : ''}${r.bar ? `?bar=${r.bar}` : ''}`;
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
