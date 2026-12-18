// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadPhotoSettings } from '../../photo/settings';
import { PhotoImportScreen } from './PhotoImportScreen';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.innerHTML = '';
  localStorage.clear();
});

function mount() {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  act(() => root.render(<PhotoImportScreen onSaved={vi.fn()} onCancel={vi.fn()} />));
  return el;
}

describe('PhotoImportScreen', () => {
  it('asks for an API key when none is set and saves it', () => {
    const el = mount();
    const input = el.querySelector<HTMLInputElement>('#pi-apikey-input')!;
    expect(input).toBeTruthy();
    expect(el.textContent).toContain('stays in this');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(input, 'sk-ant-test-123456789');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(loadPhotoSettings().apiKey).toBe('sk-ant-test-123456789');
    expect(el.querySelector('#pi-apikey-input')).toBeNull();
  });

  it('hides the key field when a key exists and offers a file picker for photos', () => {
    localStorage.setItem('piano-practice-settings', JSON.stringify({ anthropicApiKey: 'sk-ant-x' }));
    const el = mount();
    expect(el.querySelector('#pi-apikey-input')).toBeNull();
    const file = el.querySelector<HTMLInputElement>('input[type=file]')!;
    expect(file.accept).toBe('image/*');
    expect(file.multiple).toBe(true);
    expect(file.getAttribute('capture')).toBe('environment');
  });
});
