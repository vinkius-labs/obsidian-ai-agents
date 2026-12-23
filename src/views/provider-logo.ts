import { tileInk, type ByokProviderPreset } from '../byok-presets';

/** Renders a provider logo: a light/dark image pair that the stylesheet switches
 *  on Obsidian's theme (same contract as the web app's ProviderMark), falling
 *  back to a letter tile on the brand color when the asset is missing. The
 *  width/height attributes reserve the box before CSS lands: the SVG assets
 *  carry no intrinsic size, and an <img> without dimensions defaults to
 *  300x150. */
export function renderProviderLogo(host: HTMLElement, preset: ByokProviderPreset, cls: string, size: number): HTMLElement {
  const box = host.createDiv(cls);
  if (preset.logoUrl === null) {
    addLetterTile(box, preset);
    return box;
  }
  const dimensions = { width: String(size), height: String(size) };
  const light = box.createEl('img', {
    cls: 'vink-provider-logo-light',
    attr: { src: preset.logoUrl, alt: '', loading: 'lazy', ...dimensions },
  });
  const dark = box.createEl('img', {
    cls: 'vink-provider-logo-dark',
    attr: { src: preset.logoDarkUrl ?? preset.logoUrl, alt: '', loading: 'lazy', ...dimensions },
  });
  const fallback = (): void => {
    box.empty();
    addLetterTile(box, preset);
  };
  light.addEventListener('error', fallback);
  dark.addEventListener('error', fallback);
  return box;
}

function addLetterTile(box: HTMLElement, preset: ByokProviderPreset): void {
  const letter = box.createDiv('vink-provider-logo-letter');
  letter.style.backgroundColor = preset.brandColor;
  letter.style.color = tileInk(preset.brandForeground);
  letter.setText(preset.label.charAt(0));
}