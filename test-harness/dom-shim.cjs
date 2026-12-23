/* A minimal DOM for the domain smoke test: the elements and extensions the
 * A2UI renderers touch (Obsidian's createDiv/createEl/setText/addClass,
 * classList, attributes, style, listeners, createElementNS). Not a browser. */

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
    this.innerHTML = '';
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
    if (typeof props === 'string') {
      el.className = props;
    } else if (props !== null && typeof props === 'object') {
      if (props.cls !== undefined) el.className = props.cls;
      if (props.text !== undefined) el.setText(props.text);
      if (props.attr !== undefined) {
        for (const [key, value] of Object.entries(props.attr)) el.setAttribute(key, value);
      }
      if (props.type !== undefined) el.type = props.type;
      if (props.placeholder !== undefined) el.placeholder = props.placeholder;
      if (props.value !== undefined) el.value = props.value;
    }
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

function install(target, writes) {
  const document = {
    createElement: (tag) => new Element(tag),
    createElementNS: (_ns, tag) => new Element(tag),
  };
  const navigation = {
    clipboard: {
      writeText(text) {
        writes.push(text);
        return Promise.resolve();
      },
    },
  };
  target.document = document;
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