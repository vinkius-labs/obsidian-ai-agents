/* Entry for the key-guide render smoke: exports the modal and the preset/guide
 * tables so the suite can render each guide and assert it is not empty. */
export { KeyGuideModal } from '../src/views/key-guide-modal';
export { findKeyGuide, BYOK_KEY_GUIDES } from '../src/key-guides';
export { BYOK_PROVIDER_PRESETS, findPreset, tileInk } from '../src/byok-presets';