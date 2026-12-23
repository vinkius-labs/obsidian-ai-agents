/* A minimal DOM for the domain smoke test: the elements and extensions the
 * A2UI renderers touch (Obsidian's createDiv/createEl/setText/addClass,
 * classList, attributes, style, listeners, createElementNS), the host surface
 * the icon factory reads (DOMParser, document.importNode, childNodes,
 * replaceChildren) and the innerHTML serialization the marker assertions
 * read. The renderer globals mirror Electron's: window names globalThis and
 * the create* helpers ride the same scope (the popout law reads window.*). Not
 * a browser. */

'use strict';

class ClassList {
  constructor() {
    this.set = new Set();
  }

  add(...names) {
    for (const name of names) if (name) this.set.add(name);
  }

  contains(name) {
    return this.set.has(name);
  }

  /** The toggle the DOM class list offers: add, remove, or flip by force. */
  toggle(name, force) {
    if (force === true || force === undefined) this.add(name);
    else this.set.delete(name);
  }

  get length() {
    return this.set.size;
  }

  get value() {
    return [...this.set].join(' ');
  }
}

class Element {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.parentElement = null;
    this.attributes = {};
    this.dataset = datasetProxy(this.attributes);
    this.classList = new ClassList();
    this.style = {};
    this.textContent = '';
    this._html = '';
    this.listeners = new Map();
    this.disabled = false;
    this.value = '';
    this.isConnected = true;
  }

  get className() {
    return this.classList.value;
  }

  set className(value) {
    this.classList.set = new Set(String(value).split(/\s+/).filter(Boolean));
  }

  /** The markup of the children (the tests read the icon paths through it).
   *  A bare assignment with no children reads back as it was written. */
  get innerHTML() {
    if (this.children.length > 0) return this.children.map(serializeNode).join('');
    if (this._html !== '') return this._html;
    return this.textContent;
  }

  set innerHTML(value) {
    this._html = String(value);
  }

  /** The host answers both children names; the shim keeps one list. */
  get childNodes() {
    return this.children;
  }

  /** Replaces every child in place (the icon factory swaps nodes wholesale). */
  replaceChildren(...nodes) {
    this.children = [];
    this.textContent = '';
    for (const node of nodes) this.appendChild(node);
  }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === 'class') this.className = value;
  }

  getAttribute(name) {
    return this.attributes[name];
  }

  addClass(name) {
    this.classList.add(name);
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }

  dispatch(type, details) {
    const event = {
      target: this,
      preventDefault() {},
      stopPropagation() {},
      ...(details ?? {}),
    };
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }

  setText(text) {
    this.textContent = String(text);
    this.children = [];
  }

  /** Drops every child (the renderer re-draws a cell in place). */
  empty() {
    this.children = [];
    this.textContent = '';
  }

  /** Detaches the element from its parent (the renderer drops a failed
   * photo in place). */
  remove() {
    const parent = this.parentElement;
    if (parent === null) return;
    parent.children = parent.children.filter((child) => child !== this);
    this.parentElement = null;
  }

  /** Appends bare text to the element. */
  appendText(text) {
    this.textContent += String(text);
  }

  createSpan(props) {
    return this.createEl('span', props);
  }

  createDiv(props) {
    return this.createEl('div', props);
  }

  createEl(name, props) {
    const el = new Element(name);
    this.appendChild(el);
    applyProps(el, props);
    return el;
  }

  closest(selector) {
    let node = this;
    while (node !== null) {
      if (node.tagName === selector) return node;
      node = node.parentElement;
    }
    return null;
  }

  querySelector(selector) {
    return findAll(this, (node) => node !== this && matchesSelector(node, selector))[0] ?? null;
  }

  querySelectorAll(selector) {
    return findAll(this, (node) => node !== this && matchesSelector(node, selector));
  }
}

/* `el.dataset.spaceId = x` must land on the attribute the selectors read. */
function datasetProxy(attributes) {
  const attribute = (name) => `data-${String(name).replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
  return new Proxy({}, {
    get: (_target, name) => attributes[attribute(name)],
    set: (_target, name, value) => {
      attributes[attribute(name)] = String(value);
      return true;
    },
    has: (_target, name) => attribute(name) in attributes,
  });
}

/* The two selector shapes the sidebar asks for: .class and .class[attr="value"]. */
function matchesSelector(node, selector) {
  const parts = selector.match(/^([.#]?[\w-]+)(?:\[([\w-]+)="([^"]*)"\])?$/);
  if (parts === null) throw new Error(`dom-shim cannot match selector: ${selector}`);
  const [, head, attr, value] = parts;
  if (head.startsWith('.')) {
    if (!node.classList.contains(head.slice(1))) return false;
  } else if (head.startsWith('#')) {
    if (node.attributes.id !== head.slice(1)) return false;
  } else if (node.tagName !== head) return false;
  if (attr !== undefined && node.attributes[attr] !== value) return false;
  return true;
}

/** The props bucket every create* helper reads (element method and global
 *  alike, so the two stay in one law). */
function applyProps(el, props) {
  if (typeof props === 'string') {
    el.className = props;
    return;
  }
  if (props !== null && typeof props === 'object') {
    if (props.cls !== undefined) el.className = props.cls;
    if (props.text !== undefined) el.setText(props.text);
    if (props.attr !== undefined) {
      for (const [key, value] of Object.entries(props.attr)) el.setAttribute(key, value);
    }
    if (props.type !== undefined) el.type = props.type;
    if (props.placeholder !== undefined) el.placeholder = props.placeholder;
    if (props.value !== undefined) el.value = props.value;
  }
}

/** Serializes an element tree back to markup (the innerHTML read). */
function serializeNode(node) {
  const attrs = Object.entries(node.attributes).map(([key, value]) => ` ${key}="${value}"`).join('');
  return `<${node.tagName}${attrs}>${node.innerHTML ?? ''}</${node.tagName}>`;
}

/** Parses the trusted SVG subset the icon factory builds: elements,
 *  self-closing tags, double-quoted attributes, comments. The markup comes
 *  from the fixed PATHS table, never from untrusted input, so this is a
 *  subset parser, not a conformant XML one. Returns the document element. */
function parseSvgMarkup(markup) {
  const root = new Element('#fragment');
  const stack = [root];
  const addText = (text) => {
    if (text !== '') stack[stack.length - 1].textContent += text;
  };
  let i = 0;
  while (i < markup.length) {
    const open = markup.indexOf('<', i);
    if (open === -1) {
      addText(markup.slice(i));
      break;
    }
    if (open > i) addText(markup.slice(i, open));
    if (markup.startsWith('<!--', open)) {
      const end = markup.indexOf('-->', open);
      i = end === -1 ? markup.length : end + 3;
      continue;
    }
    const end = markup.indexOf('>', open);
    if (end === -1) break;
    const closing = markup.startsWith('</', open);
    const inner = markup.slice(open + (closing ? 2 : 1), end);
    if (closing) {
      if (stack.length > 1) stack.pop();
    } else {
      const selfClosing = inner.trimEnd().endsWith('/');
      const head = selfClosing ? inner.trimEnd().slice(0, -1) : inner;
      const name = head.match(/^[\w:.-]+/)?.[0] ?? 'element';
      const el = new Element(name);
      for (const attr of head.slice(name.length).matchAll(/([\w:.-]+)(?:\s*=\s*"([^"]*)")?/g)) {
        el.setAttribute(attr[1], attr[2] ?? '');
      }
      stack[stack.length - 1].appendChild(el);
      if (!selfClosing) stack.push(el);
    }
    i = end + 1;
  }
  return root.children[0] ?? root;
}

function install(target, writes) {
  const document = {
    createElement: (tag) => new Element(tag),
    createElementNS: (_ns, tag) => new Element(tag),
    /** The icon factory imports nodes from a parsed document; the test host
     *  accepts the same tree (no node independence is asserted). */
    importNode: (node) => node,
  };
  const navigation = {
    clipboard: {
      writeText(text) {
        writes.push(text);
        return Promise.resolve();
      },
    },
  };
  /* Electron's renderer IS the global: window names globalThis, and the host
   * injects the create* helpers into that same scope. Code that rides
   * window.setTimeout / window.requestAnimationFrame (the popout law) reads the
   * same objects the shim installed here. */
  target.window = target;
  const makeElement = (tag, props) => {
    const el = document.createElement(tag);
    applyProps(el, props);
    return el;
  };
  target.createEl = makeElement;
  target.createDiv = (props) => makeElement('div', props);
  target.createSpan = (props) => makeElement('span', props);
  target.document = document;
  target.DOMParser = class DOMParser {
    parseFromString(markup) {
      return { documentElement: parseSvgMarkup(markup) };
    }
  };
  Object.defineProperty(target, 'navigator', { value: navigation, configurable: true, writable: true });
  return { document, navigation };
}

function findAll(root, predicate) {
  const found = [];
  const walk = (node) => {
    if (predicate(node)) found.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return found;
}

module.exports = { Element, install, findAll };