// Photo-import settings: the API key lives in the shared AppSettings; the model choice is an extra
// field stored alongside it through the same load/saveSettings functions.
import { loadSettings, saveSettings, type AppSettings } from '../core/settings';
import { DEFAULT_MODEL, PHOTO_MODELS } from './claude';

type WithPhoto = AppSettings & { photoModel?: string };

export function loadPhotoSettings(): { apiKey: string; model: string } {
  const s = loadSettings() as WithPhoto;
  const model = PHOTO_MODELS.some((m) => m.id === s.photoModel) ? s.photoModel! : DEFAULT_MODEL;
  return { apiKey: s.anthropicApiKey ?? '', model };
}

export function saveApiKey(key: string): void {
  saveSettings({ anthropicApiKey: key.trim() || undefined });
}

export function savePhotoModel(model: string): void {
  saveSettings({ photoModel: model } as Partial<AppSettings>);
}
