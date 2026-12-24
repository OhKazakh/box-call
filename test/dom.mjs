// Just enough of a page to run app.js in node: real ids from index.html, a hand-cranked clock, no layout.
import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const VOID = /^(meta|link|input|br|img)$/;
const unescape = s => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n));

class Node {
  constructor(tag) {
    Object.assign(this, { tag, attrs: {}, kids: [], parent: null, hidden: false, disabled: false, on: {} });
    this.style = { setProperty() {} };
    this.classList = { add: c => { this.className += ` ${c}`; } };
  }
  get className() { return this.attrs.class ?? ''; }
  set className(v) { this.attrs.class = v; }
  get children() { return this.kids.filter(k => k instanceof Node); }
  get firstElementChild() { return this.children[0]; }
  get textContent() { return this.kids.map(k => k instanceof Node ? k.textContent : k).join(''); }
  set textContent(v) { this.kids = v === '' ? [] : [String(v)]; }
  set innerHTML(html) { this.kids = []; parse(html, this); }
  get clientWidth() { return 600; }
  get clientHeight() { return 400; }
  append(...kids) {
    for (const k of kids) {
      if (k instanceof Node) k.parent = this;
      this.kids.push(k instanceof Node ? k : String(k));
    }
  }
  replaceChildren(...kids) { this.kids = []; this.append(...kids); }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
    if (k === 'hidden' || k === 'disabled' || k === 'checked') this[k] = true;
    if (k === 'value') this.value = v;
  }
  hasAttribute(k) { return k in this.attrs; }
  addEventListener(type, fn) { this.on[type] = fn; }
  removeEventListener() {}
  focus() { document.activeElement = this; }
  select() {}
  click() {
    for (let n = this; n; n = n.parent) if (n.hidden || n.disabled) throw new Error(`cannot click ${this.tag} "${this.textContent}"`);
    return (this.onclick ?? this.on.click)?.({ target: this });
  }
  all() { return this.children.flatMap(k => [k, ...k.all()]); }
  querySelectorAll(selector) {
    const [, tag, id, cls, rest] = selector.match(/^(\w*)(?:#([\w-]+))?(?:\.([\w-]+))?((?:\[.+?\])*)$/);
    const wants = [...rest.matchAll(/\[([\w-]+)="?([^"\]]*)"?\]/g)];
    return this.all().filter(n => (!tag || n.tag === tag) && (!id || n.attrs.id === id)
      && (!cls || n.className.split(' ').includes(cls)) && wants.every(([, k, v]) => String(n.attrs[k] ?? n[k]) === v));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  getContext() {
    return new Proxy({}, {
      get: () => (...a) => { if (a.some(v => typeof v === 'number' && !Number.isFinite(v))) throw new Error('canvas was given a bad number'); },
      set: () => true,
    });
  }
  toBlob(done) { done(new Blob(['png'])); }
}

function parse(html, into) {
  let at = into;
  for (const [, comment, close, tag, attrs, text] of html.matchAll(/(<!.*?>)|<\/(\w+)>|<(\w+)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/gs)) {
    if (comment) continue;
    if (close) at = at.parent;
    else if (tag) {
      const n = new Node(tag);
      for (const [, k, v = ''] of attrs.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) n.setAttribute(k, unescape(v));
      at.append(n);
      if (!VOID.test(tag) && !/<polygon\/>$/.test(`<${tag}${attrs}/>`)) at = n;
    } else if (text) at.append(unescape(text));
  }
}

export function openPage() {
  const page = new Node('page'), keys = [], frames = [], copied = [];
  let clock = 0;
  parse(readFileSync(new URL('index.html', root), 'utf8'), page);
  const set = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  set('document', {
    body: page, activeElement: null,
    createElement: tag => new Node(tag),
    getElementById: id => ids.get(id) ?? null,
    querySelector: s => page.querySelector(s),
  });
  set('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  set('getComputedStyle', () => ({ color: '#222', backgroundColor: '#eee', getPropertyValue: () => '' }));
  set('ResizeObserver', class { observe() {} });
  set('Path2D', class { lineTo() {} closePath() {} });
  set('scrollTo', () => {});
  set('performance', { now: () => clock });
  set('requestAnimationFrame', fn => frames.push(fn));
  set('addEventListener', (type, fn) => type === 'keydown' && keys.push(fn));
  set('navigator', { clipboard: { writeText: async t => { copied.push(t); } } });
  const net = { down: false }, ids = new Map(page.all().map(n => [n.attrs.id, n]));
  set('fetch', async path => ({ ok: !net.down, status: net.down ? 503 : 200, json: async () => JSON.parse(readFileSync(new URL(path, root), 'utf8')) }));
  return {
    page, net, copied,
    $: id => ids.get(id) ?? null,
    press: key => keys.forEach(fn => fn({ key })),
    tick(ms = 100) { clock += ms; frames.splice(0).forEach(fn => fn(clock)); },
  };
}
