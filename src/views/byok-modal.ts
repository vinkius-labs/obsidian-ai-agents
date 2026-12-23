import { Modal } from 'obsidian';
import type { App } from 'obsidian';
import type { ModelsEntry, ModelsProvider, ModelsRef, ModelsSnapshot } from '../types';
import { isValidUrl, type ByokApi, type ByokModelDraftSpec } from '../byok';
import {
  BYOK_PROVIDER_PRESETS,
  DEFAULT_CONTEXT_WINDOW_TOKENS,
  MODEL_CONTEXT_WINDOW_OPTIONS,
  findPreset,
  tileInk,
} from '../byok-presets';
import { findKeyGuide } from '../key-guides';
import { ConfirmModal } from './modals';
import { KeyGuideModal } from './key-guide-modal';
import { renderProviderLogo } from './provider-logo';

function errorText(error: unknown): string {
  if (error instanceof Error && error.message !== '') return error.message;
  return 'The request failed. Check the Vinkius models page and try again.';
}

function contextWindowLabel(tokens: number | null | undefined): string {
  if (tokens === null || tokens === undefined) return '';
  const option = MODEL_CONTEXT_WINDOW_OPTIONS.find((candidate) => candidate.tokens === tokens);
  return option === undefined ? String(tokens) : option.label;
}

/** Brand strip: display name only, shared by the provider and model dialogs. */
function drawBrandStrip(root: HTMLElement, name: string): void {
  const strip = root.createDiv('vink-byok-brand-strip');
  strip.createEl('span', { cls: 'vink-byok-brand-name', text: name });
}

/** Shared form primitives so the BYOK dialogs match the NameDialog field idiom. */
class FieldRow {
  readonly root: HTMLElement;
  private readonly inputHost: HTMLElement;

  constructor(form: HTMLElement, labelText: string, extra?: string) {
    this.root = form.createDiv('vink-name-field');
    const row = this.root.createDiv('vink-label-row');
    row.createEl('label', { cls: 'vink-field-label', text: labelText });
    if (extra !== undefined) row.createSpan({ cls: 'vink-field-hint', text: extra });
    this.inputHost = this.root;
  }

  input(type: string, placeholder: string): HTMLInputElement {
    const input = this.inputHost.createEl('input', {
      type,
      cls: 'text-input vink-byok-input',
      attr: { placeholder, autocomplete: 'off', spellcheck: 'false' },
    });
    return input;
  }

  select(): HTMLSelectElement {
    return this.inputHost.createEl('select', { cls: 'dropdown vink-byok-input' });
  }

  checkbox(label: string): HTMLInputElement {
    const row = this.inputHost.createDiv('vink-byok-check-row');
    const input = row.createEl('input', { type: 'checkbox', cls: 'vink-byok-check' });
    row.createEl('label', { cls: 'vink-field-label', text: label });
    return input;
  }
}

const MODEL_FIELD_LABELS = {
  name: 'Model name',
  nameHint: 'Shown in the picker',
  id: 'Model ID',
  idHint: 'Exactly as your provider lists it',
  context: 'Context window',
  costs: 'USD per million tokens',
  costsHint: 'Optional',
  image: 'Image input',
  imageLabel: 'This model accepts images',
} as const;

interface ModelComposerRefs {
  nameInput: HTMLInputElement;
  modelIdInput: HTMLInputElement;
  contextSelect: HTMLSelectElement;
  inputCost: HTMLInputElement;
  outputCost: HTMLInputElement;
  imageInput: HTMLInputElement;
}

/** One model's editable fields, shared by the standalone ModelModal and the
 *  create-provider wizard so the add-a-model form reads the same everywhere.
 *  The fields append to `form`; a refs handle is returned so callers can read
 *  or clear the values without re-querying the DOM. Exported as a tested seam:
 *  the context window must survive edits even when the saved value is outside
 *  the option list. */
export function drawModelComposer(form: HTMLElement, initial?: ModelsEntryLike): ModelComposerRefs {
  const nameRow = new FieldRow(form, MODEL_FIELD_LABELS.name, MODEL_FIELD_LABELS.nameHint);
  const nameInput = nameRow.input('text', 'GPT-5');
  if (initial !== undefined) nameInput.value = initial.name;

  const idRow = new FieldRow(form, MODEL_FIELD_LABELS.id, MODEL_FIELD_LABELS.idHint);
  const modelIdInput = idRow.input('text', 'gpt-5');
  if (initial !== undefined) modelIdInput.value = initial.id;

  const contextRow = new FieldRow(form, MODEL_FIELD_LABELS.context);
  const contextSelect = contextRow.select();
  const savedContext = initial?.contextWindowTokens ?? null;
  for (const option of MODEL_CONTEXT_WINDOW_OPTIONS) {
    const element = contextSelect.createEl('option', { value: String(option.tokens), text: option.label });
    if (option.tokens === (savedContext ?? DEFAULT_CONTEXT_WINDOW_TOKENS)) element.selected = true;
  }
  // A saved window outside the option list must stay available: without it the
  // select falls back to the first option and saving would rewrite the stored
  // value with a different window.
  if (savedContext !== null && !MODEL_CONTEXT_WINDOW_OPTIONS.some((option) => option.tokens === savedContext)) {
    contextSelect.createEl('option', { value: String(savedContext), text: String(savedContext) }).selected = true;
  }

  const costRow = new FieldRow(form, MODEL_FIELD_LABELS.costs, MODEL_FIELD_LABELS.costsHint);
  const costs = costRow.root.createDiv('vink-byok-costs');
  const inputCost = costs.createEl('input', {
    type: 'number',
    cls: 'text-input vink-byok-input',
    attr: { placeholder: 'Input', step: '0.01', min: '0' },
  });
  const outputCost = costs.createEl('input', {
    type: 'number',
    cls: 'text-input vink-byok-input',
    attr: { placeholder: 'Output', step: '0.01', min: '0' },
  });
  if (initial !== undefined) {
    if (initial.inputCostPerMillion !== null && initial.inputCostPerMillion !== undefined) inputCost.value = String(initial.inputCostPerMillion);
    if (initial.outputCostPerMillion !== null && initial.outputCostPerMillion !== undefined) outputCost.value = String(initial.outputCostPerMillion);
  }

  const imageRow = new FieldRow(form, MODEL_FIELD_LABELS.image);
  const imageInput = imageRow.checkbox(MODEL_FIELD_LABELS.imageLabel);
  if (initial?.supportsImageInput === true) imageInput.checked = true;

  return { nameInput, modelIdInput, contextSelect, inputCost, outputCost, imageInput };
}

function parseCost(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function readModelDraft(refs: ModelComposerRefs): {
  name: string;
  modelId: string;
  contextWindowTokens: number;
  inputCostPerMillion: number | null;
  outputCostPerMillion: number | null;
  supportsImageInput: boolean;
} {
  return {
    name: refs.nameInput.value.trim(),
    modelId: refs.modelIdInput.value.trim(),
    contextWindowTokens: Number(refs.contextSelect.value ?? DEFAULT_CONTEXT_WINDOW_TOKENS),
    inputCostPerMillion: parseCost(refs.inputCost.value),
    outputCostPerMillion: parseCost(refs.outputCost.value),
    supportsImageInput: refs.imageInput.checked,
  };
}

function clearModelComposer(refs: ModelComposerRefs): void {
  refs.nameInput.value = '';
  refs.modelIdInput.value = '';
  refs.contextSelect.value = String(DEFAULT_CONTEXT_WINDOW_TOKENS);
  refs.inputCost.value = '';
  refs.outputCost.value = '';
  refs.imageInput.checked = false;
}

export interface ProviderSubmitDraft {
  kind: string;
  name: string;
  baseUrl: string;
  apiFormat: string;
  apiKey?: string;
  providerId?: string;
  hasCredential?: boolean;
}

interface ProviderModalOptions {
  title: string;
  description: string;
  /** Present when editing an existing provider. */
  initial?: ModelsProvider;
  /** Save the provider and its first models in one shot; create mode passes the
   *  draft models, edit mode passes none. */
  onSubmit: (draft: ProviderSubmitDraft, models: ByokModelDraftSpec[]) => Promise<void>;
  /** Fired when the modal closes, so the caller can refresh its lists. */
  onClosed?: () => void;
}

/** Wizard steps, shown on the stepper bar. Labels only, never numbered. The flow
 *  mirrors the web app: Choose Provider, Configure Connection, Add Model, and it
 *  requires at least one model so a new provider is runnable on arrival. */
const WIZARD_STEP_LABELS = ['Provider', 'Connection', 'Models'] as const;

/** Create a provider and its models in three guided steps, or edit one provider's
 *  connection. Create mode adds one or more models before saving so a new
 *  provider is runnable on arrival; edit mode only touches the connection and
 *  leaves the model list to the provider manager. */
export class ProviderModal extends Modal {
  private kind = '';
  private tiles = new Map<string, HTMLElement>();
  private brandStrip: HTMLElement | null = null;
  private stepsHost: HTMLElement | null = null;
  private stepPills: HTMLElement[] = [];
  private providerPanel: HTMLElement | null = null;
  private connectionPanel: HTMLElement | null = null;
  private modelsPanel: HTMLElement | null = null;
  private nameInput: HTMLInputElement | null = null;
  private baseUrlInput: HTMLInputElement | null = null;
  private apiFormatSelect: HTMLSelectElement | null = null;
  private keyInput: HTMLInputElement | null = null;
  private keyVisibleButton: HTMLButtonElement | null = null;
  private keyGuideButton: HTMLButtonElement | null = null;
  private keyHint: HTMLElement | null = null;
  private modelComposerRefs: ModelComposerRefs | null = null;
  private modelNote: HTMLElement | null = null;
  private modelAddButton: HTMLButtonElement | null = null;
  private draftsHost: HTMLElement | null = null;
  private modelDrafts: ByokModelDraftSpec[] = [];
  private errorHost: HTMLElement | null = null;
  private actionsHost: HTMLElement | null = null;
  private submitButton: HTMLButtonElement | null = null;
  private primaryLabel = '';
  private step = 0;
  private creating = false;
  private nameDirty = false;
  private submitting = false;

  constructor(app: App, private readonly opts: ProviderModalOptions) {
    super(app);
  }

  onOpen(): void {
    const root = this.contentEl;
    this.modalEl.addClass('vink-modal-byok');
    this.modalEl.setAttribute('aria-label', this.opts.title);
    root.empty();
    root.addClass('vink-byok-modal');
    this.creating = this.opts.initial === undefined;

    root.createEl('h2', { cls: 'vink-dialog-title', text: this.opts.title });
    root.createEl('p', { cls: 'vink-dialog-sub', text: this.opts.description });
    this.brandStrip = root.createDiv('vink-byok-brand-strip');
    this.buildPanels(root);

    this.errorHost = root.createDiv('vink-byok-error');
    this.actionsHost = root.createDiv('vink-dialog-actions');

    this.syncPreset();
    this.refreshTileSelection();
    this.refreshBrandStrip();
    this.showStep(this.creating ? 0 : 1);
  }

  /** The choose-provider grid, connection fields and model composer, each as its
   *  own panel so the wizard shows exactly one step at a time. */
  private buildPanels(root: HTMLElement): void {
    const wizard = root.createDiv(this.creating ? 'vink-byok-wizard' : undefined);
    if (this.creating) this.drawStepper(wizard);
    this.providerPanel = this.drawProviderPanel(wizard.createDiv('vink-byok-panel'));
    this.connectionPanel = this.drawConnectionPanel(wizard.createDiv('vink-byok-panel'));
    if (this.creating) this.modelsPanel = this.drawModelsPanel(wizard.createDiv('vink-byok-panel'));
  }

  /** Step 1: the provider preset grid. Choosing a tile picks the provider and
   *  advances to the connection step, like the web wizard. */
  private drawProviderPanel(panel: HTMLElement): HTMLElement {
    panel.addClass('vink-byok-panel-provider');
    const form = panel.createDiv('vink-name-fields');
    this.kind = this.opts.initial?.kind ?? '';
    const presetRow = new FieldRow(form, 'Provider');
    const grid = presetRow.root.createDiv('vink-byok-preset-grid');
    for (const preset of BYOK_PROVIDER_PRESETS) {
      const tile = grid.createEl('button', {
        cls: 'vink-byok-tile',
        attr: { type: 'button', 'aria-pressed': 'false' },
      });
      tile.style.backgroundColor = preset.brandColor;
      tile.style.color = tileInk(preset.brandForeground);
      renderProviderLogo(tile, preset, 'vink-byok-tile-logo', 28);
      tile.createEl('span', { cls: 'vink-byok-tile-label', text: preset.label });
      tile.addEventListener('click', () => this.pickPreset(preset.kind));
      this.tiles.set(preset.kind, tile);
    }
    if (this.opts.initial !== undefined && !this.tiles.has(this.kind)) {
      grid.createDiv('vink-byok-tile-note').setText(
        `${this.opts.initial.name} keeps its saved settings; Vinkius no longer lists this provider preset.`,
      );
    }
    return panel;
  }

  /** Step 2 and the edit form: display name, base URL, API format, key. */
  private drawConnectionPanel(panel: HTMLElement): HTMLElement {
    panel.addClass('vink-byok-panel-connection');
    const form = panel.createDiv('vink-name-fields');
    this.nameInput = this.addNameField(form);
    this.baseUrlInput = this.addBaseUrlField(form);
    this.apiFormatSelect = this.addApiFormatField(form);
    this.keyInput = this.addKeyField(form);
    return panel;
  }

  private addNameField(form: HTMLElement): HTMLInputElement {
    const nameRow = new FieldRow(form, 'Display name');
    const input = nameRow.input('text', 'My OpenAI account');
    if (this.opts.initial !== undefined) {
      input.value = this.opts.initial.name;
      this.nameDirty = true;
    }
    input.addEventListener('input', () => {
      this.nameDirty = true;
      this.refreshFooter();
    });
    return input;
  }

  private addBaseUrlField(form: HTMLElement): HTMLInputElement {
    const urlRow = new FieldRow(form, 'Base URL', 'Your endpoint, with trailing slash allowed');
    const input = urlRow.input('text', 'https://api.example.com/v1');
    if (this.opts.initial !== undefined) input.value = this.opts.initial.baseUrl;
    input.addEventListener('input', () => this.refreshFooter());
    return input;
  }

  private addApiFormatField(form: HTMLElement): HTMLSelectElement {
    const formatRow = new FieldRow(form, 'API format');
    return formatRow.select();
  }

  private addKeyField(form: HTMLElement): HTMLInputElement {
    const keyRow = new FieldRow(form, 'API key');
    const input = keyRow.input('password', 'sk-…');
    input.addEventListener('input', () => this.refreshFooter());
    const keyActions = keyRow.root.createDiv('vink-byok-key-actions');
    this.keyVisibleButton = keyActions.createEl('button', { text: 'Show', attr: { type: 'button' } });
    this.keyVisibleButton.addEventListener('click', () => {
      const current = this.keyInput;
      if (current === null) return;
      const visible = current.type === 'text';
      current.type = visible ? 'password' : 'text';
      this.keyVisibleButton?.setText(visible ? 'Show' : 'Hide');
    });
    this.keyGuideButton = keyActions.createEl('button', {
      text: 'How to create your key',
      attr: { type: 'button' },
    });
    this.keyGuideButton.addEventListener('click', () => {
      const preset = findPreset(this.kind);
      if (preset === null) return;
      new KeyGuideModal(this.app, preset).open();
    });
    this.keyHint = keyRow.root.createEl('p', { cls: 'vink-field-hint' });
    return input;
  }

  /** The models step: add one or more models that will be attached to the new
   *  provider when it is saved. */
  private drawModelsPanel(panel: HTMLElement): HTMLElement {
    panel.addClass('vink-byok-panel-models');
    const form = panel.createDiv('vink-name-fields');
    form.createEl('h3', { cls: 'vink-byok-panel-title', text: 'Models' });
    form.createEl('p', {
      cls: 'vink-field-hint',
      text: 'Add one or more models. You can keep adding more later from the provider list.',
    });
    this.modelComposerRefs = drawModelComposer(form);
    const composerActions = form.createDiv('vink-byok-composer-actions');
    this.modelAddButton = composerActions.createEl('button', {
      text: 'Add model',
      cls: 'mod-cta',
      attr: { type: 'button' },
    });
    this.modelAddButton.addEventListener('click', () => this.addModelDraft());
    this.modelNote = form.createEl('p', { cls: 'vink-field-hint' });
    this.draftsHost = form.createDiv('vink-byok-drafts');
    this.renderDrafts();
    return panel;
  }

  /** The stepper bar: three labelled steps, never numbered. Clicking a step label
   *  jumps back to it when its prerequisites hold. */
  private drawStepper(host: HTMLElement): void {
    this.stepsHost = host.createDiv('vink-byok-steps');
    this.stepPills = [];
    WIZARD_STEP_LABELS.forEach((label, index) => {
      const pill = this.stepsHost!.createEl('button', {
        cls: 'vink-byok-step',
        text: label,
        attr: { type: 'button' },
      });
      pill.addEventListener('click', () => {
        if (this.canEnterStep(index)) this.showStep(index);
      });
      this.stepPills.push(pill);
      if (index < WIZARD_STEP_LABELS.length - 1) this.stepsHost!.createDiv('vink-byok-step-line');
    });
  }

  /** Whether a step can be opened: going back is always fine, moving forward needs
   *  the earlier step valid. */
  private canEnterStep(target: number): boolean {
    if (target <= 0) return true;
    if (this.kind === '') return false;
    return target < 2 || this.providerValid();
  }

  /** Show one panel per step. Edit mode has no stepper and only the connection. */
  private showStep(step: number): void {
    if (!this.creating) step = 1;
    this.step = step;
    const panels = [this.providerPanel, this.connectionPanel, this.modelsPanel];
    panels.forEach((panel, index) => {
      if (panel !== null) panel.style.display = index === step ? '' : 'none';
    });
    if (this.creating) this.refreshStepper();
    this.renderFooter();
  }

  /** Mark the current step and fill the connector up to it. */
  private refreshStepper(): void {
    this.stepPills.forEach((pill, index) => {
      pill.toggleClass('is-active', index === this.step);
      pill.toggleClass('is-done', index < this.step);
    });
    const host = this.stepsHost;
    if (host === null) return;
    const lines = Array.from(host.querySelectorAll<HTMLElement>('.vink-byok-step-line'));
    lines.forEach((line, index) => line.toggleClass('is-filled', index < this.step));
  }

  /** Rebuild the footer for the current step; the CTA is stored so the busy state
   *  and per-step validation can reach it. */
  private renderFooter(): void {
    const host = this.actionsHost;
    if (host === null) return;
    host.empty();
    this.submitButton = null;
    if (!this.creating) {
      // Editing has no steps: Back closes the dialog, as the modal's X does.
      const back = host.createEl('button', { text: 'Back', attr: { type: 'button' } });
      back.addEventListener('click', () => this.close());
      this.primaryLabel = 'Save provider';
      this.submitButton = host.createEl('button', { text: this.primaryLabel, cls: 'mod-cta', attr: { type: 'button' } });
      this.submitButton.addEventListener('click', () => void this.submitProviderOnly());
    } else if (this.step === 1) {
      this.addBackButton(host, 0);
      this.primaryLabel = 'Continue';
      this.submitButton = host.createEl('button', { text: this.primaryLabel, cls: 'mod-cta', attr: { type: 'button' } });
      this.submitButton.addEventListener('click', () => this.showStep(2));
    } else if (this.step === 2) {
      this.addBackButton(host, 1);
      this.primaryLabel = 'Add provider';
      this.submitButton = host.createEl('button', { text: this.primaryLabel, cls: 'mod-cta', attr: { type: 'button' } });
      this.submitButton.addEventListener('click', () => void this.submitWithModels());
    }
    // Step 0 builds no buttons, so hide the empty bar instead of leaving a lone
    // separator. Closing happens via the modal's X, as usual.
    host.style.display = host.childElementCount === 0 ? 'none' : '';
    this.refreshFooter();
  }

  private addBackButton(host: HTMLElement, step: number): void {
    const back = host.createEl('button', { text: 'Back', attr: { type: 'button' } });
    back.addEventListener('click', () => this.showStep(step));
  }

  /** Enable the CTA only when its preconditions hold. Step 0 has no CTA (the grid
   *  is the only action), so a busy button only appears on steps 1 and 2. */
  private refreshFooter(): void {
    const button = this.submitButton;
    if (button === null) return;
    if (!this.creating) {
      button.disabled = !this.providerValid();
    } else if (this.step === 1) {
      button.disabled = !this.providerValid();
    } else {
      button.disabled = this.modelDrafts.length === 0;
    }
  }

  private addModelDraft(): void {
    if (this.modelComposerRefs === null) return;
    const draft = readModelDraft(this.modelComposerRefs);
    const note = this.modelNote;
    if (draft.name === '') {
      note?.setText('Set a model name and a model ID before adding it.');
      return;
    }
    if (draft.modelId === '') {
      note?.setText('Set the model ID exactly as your provider lists it.');
      return;
    }
    if (this.modelDrafts.some((entry) => entry.modelId === draft.modelId)) {
      note?.setText(`${draft.modelId} is already in the list. Remove it first, or add another model.`);
      return;
    }
    this.modelDrafts.push({
      modelId: draft.modelId,
      name: draft.name,
      contextWindowTokens: draft.contextWindowTokens,
      inputCostPerMillion: draft.inputCostPerMillion,
      outputCostPerMillion: draft.outputCostPerMillion,
      supportsImageInput: draft.supportsImageInput,
    });
    clearModelComposer(this.modelComposerRefs);
    note?.setText('');
    this.renderDrafts();
    this.refreshFooter();
  }

  private removeModelDraft(index: number): void {
    this.modelDrafts.splice(index, 1);
    this.renderDrafts();
    this.refreshFooter();
  }

  private renderDrafts(): void {
    const host = this.draftsHost;
    if (host === null) return;
    host.empty();
    if (this.modelDrafts.length === 0) return;
    this.modelDrafts.forEach((draft, index) => {
      const row = host.createDiv('vink-byok-draft');
      const main = row.createDiv('vink-byok-draft-main');
      main.createEl('span', { cls: 'vink-byok-model-name', text: draft.name });
      const meta: string[] = [draft.modelId, contextWindowLabel(draft.contextWindowTokens)].filter((part) => part !== '');
      main.createEl('span', { cls: 'vink-field-hint', text: meta.join(' · ') });
      const remove = row.createEl('button', { text: 'Remove', attr: { type: 'button' } });
      remove.addEventListener('click', () => this.removeModelDraft(index));
    });
  }

  onClose(): void {
    this.contentEl.empty();
    this.tiles.clear();
    this.brandStrip = null;
    this.stepsHost = null;
    this.stepPills = [];
    this.providerPanel = null;
    this.connectionPanel = null;
    this.modelsPanel = null;
    this.nameInput = null;
    this.baseUrlInput = null;
    this.apiFormatSelect = null;
    this.keyInput = null;
    this.keyVisibleButton = null;
    this.keyGuideButton = null;
    this.keyHint = null;
    this.modelComposerRefs = null;
    this.modelNote = null;
    this.modelAddButton = null;
    this.draftsHost = null;
    this.modelDrafts = [];
    this.errorHost = null;
    this.actionsHost = null;
    this.submitButton = null;
    this.opts.onClosed?.();
  }

  private pickPreset(kind: string): void {
    this.kind = kind;
    this.nameDirty = false;
    this.refreshTileSelection();
    this.refreshBrandStrip();
    this.syncPreset(true);
    if (this.creating) this.showStep(1);
    else this.refreshFooter();
  }

  private refreshTileSelection(): void {
    for (const [kind, tile] of this.tiles) {
      const selected = kind === this.kind;
      tile.setAttribute('aria-pressed', String(selected));
      tile.toggleClass('is-selected', selected);
    }
  }

  /** The step header shows only the provider name, never a logo (no avatars in
   *  the wizard steps). */
  private refreshBrandStrip(): void {
    const strip = this.brandStrip;
    if (strip === null) return;
    strip.empty();
    const preset = findPreset(this.kind);
    strip.style.display = preset === null ? 'none' : '';
    if (preset === null) return;
    strip.createEl('span', { cls: 'vink-byok-brand-name', text: preset.label });
  }

  private providerValid(): boolean {
    if (this.kind === '') return false;
    if ((this.nameInput?.value.trim() ?? '') === '') return false;
    if (!isValidUrl(this.baseUrlInput?.value ?? '')) return false;
    const preset = findPreset(this.kind);
    if (preset !== null && preset.requiresCredential) {
      const key = this.keyInput?.value.trim() ?? '';
      if (key === '' && this.opts.initial?.hasCredential !== true) return false;
    }
    return true;
  }

  /** fillDefaults repoints name/base URL at the freshly picked preset; opening
   *  the modal for an existing provider keeps the saved values instead. */
  private syncPreset(fillDefaults = false): void {
    const preset = findPreset(this.kind);
    if (preset === null) return;
    if (fillDefaults || this.opts.initial === undefined) {
      if (!this.nameDirty && this.nameInput !== null) this.nameInput.value = preset.label;
      if (this.baseUrlInput !== null) this.baseUrlInput.value = preset.defaultBaseUrl;
    }
    if (this.apiFormatSelect !== null) {
      this.apiFormatSelect.empty();
      const saved = this.opts.initial?.apiFormat ?? '';
      let hasSaved = false;
      for (const format of preset.apiFormats) {
        this.apiFormatSelect.createEl('option', { value: format, text: format });
        if (format === saved) hasSaved = true;
      }
      // A saved format outside the preset list stays available so editing never
      // rewrites the stored format with the preset default.
      if (saved !== '' && !hasSaved && !fillDefaults) {
        this.apiFormatSelect.createEl('option', { value: saved, text: saved });
        hasSaved = true;
      }
      this.apiFormatSelect.value = !fillDefaults && hasSaved ? saved : preset.defaultApiFormat;
    }
    const key = this.keyInput;
    if (key !== null) {
      const editingSaved = this.opts.initial !== undefined && this.opts.initial.hasCredential;
      if (preset.requiresCredential) {
        key.placeholder = 'sk-…';
        this.keyHint?.setText(
          editingSaved && key.value.trim() === ''
            ? 'Stored securely by Vinkius. Leave empty to keep the saved key.'
            : 'Vinkius encrypts this key on its servers; only your organization can use it.',
        );
      } else {
        key.placeholder = 'Optional';
        this.keyHint?.setText('This provider may run without a key.');
      }
    }
    if (this.keyGuideButton !== null) {
      this.keyGuideButton.style.display =
        findKeyGuide(preset.kind) !== null || preset.keyUrl !== '' ? '' : 'none';
    }
  }

  private setBusy(busy: boolean): void {
    this.submitting = busy;
    const button = this.submitButton;
    if (button === null) return;
    button.disabled = busy;
    button.setText(busy ? 'Saving…' : this.primaryLabel);
  }

  private showError(error: unknown): void {
    this.errorHost?.setText(errorText(error));
  }

  private buildProviderDraft(): ProviderSubmitDraft {
    return {
      kind: this.kind,
      name: this.nameInput?.value.trim() ?? '',
      baseUrl: this.baseUrlInput?.value ?? '',
      apiFormat: this.apiFormatSelect?.value ?? '',
      apiKey: this.keyInput?.value ?? '',
      ...(this.opts.initial !== undefined
        ? { providerId: this.opts.initial.id, hasCredential: this.opts.initial.hasCredential }
        : {}),
    };
  }

  /** Edit mode: only the provider connection changes; models are managed in the
   *  provider list. */
  private async submitProviderOnly(): Promise<void> {
    if (this.submitting) return;
    if (!this.providerValid()) {
      this.errorHost?.setText('Finish the provider fields before saving.');
      return;
    }
    this.errorHost?.setText('');
    this.setBusy(true);
    try {
      await this.opts.onSubmit(this.buildProviderDraft(), []);
      this.close();
    } catch (error) {
      this.showError(error);
      this.setBusy(false);
    }
  }

  /** Create mode: save the provider and every added model in one shot. */
  private async submitWithModels(): Promise<void> {
    if (this.submitting) return;
    if (this.kind === '') {
      this.errorHost?.setText('Pick a provider preset first.');
      return;
    }
    if (this.modelDrafts.length === 0) {
      this.errorHost?.setText('Add at least one model so the provider is ready to run.');
      return;
    }
    this.errorHost?.setText('');
    this.setBusy(true);
    try {
      await this.opts.onSubmit(this.buildProviderDraft(), this.modelDrafts);
      this.close();
    } catch (error) {
      this.showError(error);
      this.setBusy(false);
    }
  }
}

interface ModelSubmitDraft {
  name: string;
  modelId: string;
  contextWindowTokens: number;
  inputCostPerMillion?: number | null;
  outputCostPerMillion?: number | null;
  supportsImageInput?: boolean;
}

interface ModelModalOptions {
  title: string;
  description: string;
  initial?: ModelsEntryLike;
  onSubmit: (draft: ModelSubmitDraft) => Promise<void>;
}

interface ModelsEntryLike {
  name: string;
  id: string;
  contextWindowTokens?: number | null;
  inputCostPerMillion?: number | null;
  outputCostPerMillion?: number | null;
  supportsImageInput?: boolean;
}

/** Add or edit one model: name, model ID, context window, optional costs, image input. */
export class ModelModal extends Modal {
  private composerRefs: ModelComposerRefs | null = null;
  private errorHost: HTMLElement | null = null;
  private submitButton: HTMLButtonElement | null = null;
  private submitting = false;

  constructor(app: App, private readonly opts: ModelModalOptions) {
    super(app);
  }

  onOpen(): void {
    const root = this.contentEl;
    this.modalEl.addClass('vink-modal-byok');
    this.modalEl.setAttribute('aria-label', this.opts.title);
    root.empty();
    root.addClass('vink-byok-modal');

    root.createEl('h2', { cls: 'vink-dialog-title', text: this.opts.title });
    root.createEl('p', { cls: 'vink-dialog-sub', text: this.opts.description });

    const form = root.createDiv('vink-name-fields');
    this.composerRefs = drawModelComposer(form, this.opts.initial);

    this.errorHost = root.createDiv('vink-byok-error');

    const actions = form.createDiv('vink-dialog-actions');
    this.submitButton = actions.createEl('button', {
      text: this.opts.initial === undefined ? 'Add model' : 'Save model',
      cls: 'mod-cta',
      attr: { type: 'button' },
    });
    this.submitButton.addEventListener('click', () => void this.submit());
  }

  onClose(): void {
    this.contentEl.empty();
    this.composerRefs = null;
    this.errorHost = null;
    this.submitButton = null;
  }

  private setBusy(busy: boolean): void {
    this.submitting = busy;
    const button = this.submitButton;
    if (button === null) return;
    button.disabled = busy;
    button.setText(busy ? 'Saving…' : this.opts.initial === undefined ? 'Add model' : 'Save model');
  }

  private async submit(): Promise<void> {
    if (this.submitting) return;
    if (this.composerRefs === null) return;
    const draft = readModelDraft(this.composerRefs);
    this.errorHost?.setText('');
    this.setBusy(true);
    try {
      await this.opts.onSubmit(draft);
      this.close();
    } catch (error) {
      this.errorHost?.setText(errorText(error));
      this.setBusy(false);
    }
  }
}

interface ProviderModelsOptions {
  provider: ModelsProvider;
  api: ByokApi;
  loadSnapshot: () => Promise<ModelsSnapshot>;
  /** Called after any mutation so the store and settings view can refresh. */
  onChanged: () => Promise<void>;
}

/** Manage one provider: its models, the active pick, edit and delete. */
export class ProviderModelsModal extends Modal {
  private snapshot: ModelsSnapshot | null = null;
  private errorHost: HTMLElement | null = null;
  private busy = false;

  constructor(app: App, private readonly opts: ProviderModelsOptions) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass('vink-modal-byok');
    this.modalEl.setAttribute('aria-label', this.opts.provider.name);
    void this.loadAndDraw(this.opts.loadSnapshot);
  }

  onClose(): void {
    this.contentEl.empty();
    this.snapshot = null;
    this.errorHost = null;
  }

  private async loadAndDraw(loadSnapshot: () => Promise<ModelsSnapshot>): Promise<void> {
    try {
      this.snapshot = await loadSnapshot();
    } catch {
      this.snapshot = null;
    }
    this.draw();
  }

  private draw(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass('vink-byok-modal');
    const provider = this.opts.provider;
    const snapshot = this.snapshot;
    const preset = findPreset(provider.kind);

    drawBrandStrip(root, provider.name);
    const details = [preset?.label ?? provider.kind, provider.baseUrl].filter((part) => part !== '');
    root.createEl('p', { cls: 'vink-dialog-sub', text: details.join(' · ') });

    if (snapshot === null) {
      root.createEl('p', { cls: 'vink-dialog-sub', text: 'The models could not be loaded.' });
    } else {
      const entries = snapshot.configuredModels.filter((entry) => entry.providerId === provider.id);
      if (entries.length === 0) {
        root.createEl('p', { cls: 'vink-dialog-sub', text: 'No models yet. Add one below.' });
      } else {
        const list = root.createDiv('vink-byok-list');
        for (const entry of entries) this.drawEntry(list, entry, snapshot.activeModel);
      }
    }

    this.errorHost = root.createDiv('vink-byok-error');
    const actions = root.createDiv('vink-dialog-actions vink-byok-actions');
    // Destructive on the left, primary CTA last (right edge).
    actions.createEl('button', { text: 'Delete provider', cls: 'mod-warning vink-byok-action-left' }).addEventListener('click', () => {
      new ConfirmModal(
        this.app,
        'Delete this provider',
        `This removes ${provider.name} and all of its models from your organization. This cannot be undone.`,
        'Delete provider',
        () => {
          void this.run('Delete provider', () => this.opts.api.deleteProvider(provider.id)).then((ok) => {
            // The provider is gone: its manager modal must not linger.
            if (ok) this.close();
          });
        },
      ).open();
    });
    actions.createEl('button', { text: 'Edit provider' }).addEventListener('click', () => {
      this.openProviderModal();
    });
    actions.createEl('button', { text: 'Add model', cls: 'mod-cta' }).addEventListener('click', () => {
      this.openModelModal(undefined, 'Add model');
    });
  }

  private drawEntry(list: HTMLElement, entry: ModelsEntry, activeModel: ModelsRef | null): void {
    const row = list.createDiv('vink-byok-row');
    const column = row.createDiv('vink-byok-row-main');
    const titleRow = column.createDiv('vink-byok-title-row');
    titleRow.createEl('span', { cls: 'vink-byok-model-name', text: entry.name });
    if (activeModel !== null && activeModel.providerId === entry.providerId && activeModel.modelId === entry.id) {
      titleRow.createSpan({ cls: 'vink-byok-active', text: 'In use' });
    }
    const meta: string[] = [entry.id];
    const context = contextWindowLabel(entry.contextWindowTokens);
    if (context !== '') meta.push(context);
    column.createEl('span', { cls: 'vink-field-hint', text: meta.join(' · ') });

    const controls = row.createDiv('vink-byok-row-controls');
    // Destructive on the left; the action buttons sit to its right.
    controls.createEl('button', { text: 'Remove' }).addEventListener('click', () => {
      new ConfirmModal(
        this.app,
        'Remove this model',
        `${entry.name} is removed from your organization. This cannot be undone.`,
        'Remove model',
        () => void this.run('Remove model', () => this.opts.api.removeModel(entry.providerId, entry.id)),
      ).open();
    });
    controls.createEl('button', {
      text: entry.enabled ? 'Disable' : 'Enable',
    }).addEventListener('click', () => {
      void this.run(
        entry.enabled ? 'Disable model' : 'Enable model',
        // The toggle sends the configuration only when the entry has one: the
        // default window must not be written into a model that has none.
        () => this.opts.api.setModelEnabled(
          entry.providerId,
          entry.id,
          !entry.enabled,
          entry.contextWindowTokens === null ? undefined : { contextWindowTokens: entry.contextWindowTokens },
        ),
      );
    });
    if (activeModel === null || activeModel.providerId !== entry.providerId || activeModel.modelId !== entry.id) {
      controls.createEl('button', { text: 'Use' }).addEventListener('click', () => {
        void this.run('Use model', () => this.opts.api.setActiveModel({ providerId: entry.providerId, modelId: entry.id }));
      });
    }
    controls.createEl('button', { text: 'Edit' }).addEventListener('click', () => {
      this.openModelModal(entry, 'Edit model');
    });
  }

  /** After a successful mutation, reload the snapshot and notify the caller, so
   *  the list and the store show the change right away. */
  private async refreshAfterMutation(): Promise<void> {
    await this.loadAndDraw(this.opts.loadSnapshot);
    await this.opts.onChanged();
  }

  private openProviderModal(): void {
    const provider = this.opts.provider;
    new ProviderModal(this.app, {
      title: 'Edit provider',
      description: `${provider.name} keeps its models. Changes to the base URL apply to new runs.`,
      initial: provider,
      onSubmit: async (draft) => {
        await this.opts.api.saveProvider(draft);
        await this.refreshAfterMutation();
      },
    }).open();
  }

  private openModelModal(initial: ModelsEntryLike | undefined, title: string): void {
    new ModelModal(this.app, {
      title,
      description: `${this.opts.provider.name}: copy the model ID exactly as your provider lists it.`,
      initial,
      onSubmit: async (draft) => {
        if (initial === undefined) {
          await this.opts.api.addModel({
            providerId: this.opts.provider.id,
            modelId: draft.modelId,
            name: draft.name,
            contextWindowTokens: draft.contextWindowTokens,
            inputCostPerMillion: draft.inputCostPerMillion,
            outputCostPerMillion: draft.outputCostPerMillion,
            supportsImageInput: draft.supportsImageInput,
          });
        } else {
          await this.opts.api.updateModel(initial.id, {
            providerId: this.opts.provider.id,
            modelId: draft.modelId,
            name: draft.name,
            contextWindowTokens: draft.contextWindowTokens,
            inputCostPerMillion: draft.inputCostPerMillion,
            outputCostPerMillion: draft.outputCostPerMillion,
            supportsImageInput: draft.supportsImageInput,
          });
        }
        await this.refreshAfterMutation();
      },
    }).open();
  }

  /** Runs a mutation, reloads the snapshot and notifies the caller. Resolves to
   *  true when the whole path succeeded, so destructive flows can close their
   *  modal afterwards. */
  private async run(label: string, action: () => Promise<void>): Promise<boolean> {
    if (this.busy) return false;
    this.busy = true;
    this.errorHost?.setText(label + '…');
    try {
      await action();
      await this.loadAndDraw(this.opts.loadSnapshot);
      await this.opts.onChanged();
      this.errorHost?.setText('');
      return true;
    } catch (error) {
      this.errorHost?.setText(errorText(error));
      return false;
    } finally {
      this.busy = false;
    }
  }
}