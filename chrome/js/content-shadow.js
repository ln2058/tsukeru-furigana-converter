/*
Module: content-shadow
Purpose: Add furigana inside open shadow roots (web components, such as Bilibili's comment section), which page processing (content-dom) and Tsukeru's page CSS (content.css) do not reach: find open shadow roots, watch them for new text, process their Japanese text with the same batches, requests and insertion as page text, give each root Tsukeru's furigana styles, and keep the page's furigana settings in step there.

Inputs:
- Open shadow roots of elements on the page (found once when furigana is applied, as elements are added, and as custom elements are defined later), and the open shadow roots nested inside them.
- Mutations inside watched shadow roots, and scrolling (text near the viewport is processed first; the rest waits until the reader scrolls near it).
- The furigana rules of content.css, read once through the background (`getContentStyles`), the `data-tsukeru-*` attributes on the page root, and the body's `tsukeru-furigana-disabled` class.

Outputs:
- Furigana wrappers inside shadow roots (content-dom's buildBatches, applyBatchResult and sanitizer), with word states applied (applyWordStatesTo).
- `trackedShadowRoots()` for content-dom's word lists (word states, the popup's This page list).
- `startShadowRoots(settings)`, `stopShadowRoots()` (furigana cleared, kept on the page hidden) and `clearShadowRoots()` (full teardown) for content-main.

Side Effects:
- Adds one `<style data-tsukeru-shadow-style>` to each shadow root that gets furigana, and copies the page root's furigana attributes (and `data-tsukeru-furigana-disabled` for the body's class) onto that root's host element, so the rewritten rules apply inside.
- One MutationObserver per watched shadow root, one on the page body for new hosts, one on the page root's and body's attributes, a passive scroll listener, and a short-lived timer while custom elements wait to be defined. All stop when furigana is cleared; a full clear restores the original text and removes the styles and copied attributes.

Failure Modes:
- Closed shadow roots are never reached. Without the styles (the background unreachable) ruby still shows with the browser's own look.
- At most SHADOW_MAX_ROOTS roots are watched and SHADOW_SCAN_MAX_NODES nodes walked per scan; text beyond that is left without furigana.
- A failed or refused request leaves that text plain, as on the page.

Security Notes:
- Backend HTML is inserted only through content-dom's sanitizer (replaceTextNodeWithHtml), like page text.
- The style text is Tsukeru's own content.css from the extension package; only rule selectors are rewritten, and only `data-tsukeru-*` attributes are copied onto hosts.
- Only Japanese text goes to the background's furigana request, like page text; nothing is logged.
*/

const SHADOW_MAX_ROOTS = 2000;
const SHADOW_SCAN_MAX_NODES = 20000;
const SHADOW_DRAIN_DELAY_MS = 250;
const SHADOW_SCROLL_DRAIN_DELAY_MS = 150;
const SHADOW_MAX_NODES_PER_DRAIN = 400;
const SHADOW_MAX_PENDING_CHECKS = 3000;
const SHADOW_NEAR_VIEWPORT_PX = 1200;
const SHADOW_INITIAL_SLICE = 2000;
const SHADOW_UPGRADE_CHECK_MS = 1000;
const SHADOW_UPGRADE_MAX_CHECKS = 30;
const SHADOW_UPGRADE_MAX_ELEMENTS = 500;
const SHADOW_STYLE_ATTR = 'data-tsukeru-shadow-style';
const SHADOW_DISABLED_ATTR = 'data-tsukeru-furigana-disabled';
const SHADOW_DISABLED_CLASS = 'tsukeru-furigana-disabled';
// Rules for Tsukeru's own interface and site corrections are not needed inside page components.
const SHADOW_STYLE_SKIP_RE = /tsukeru-(?:word-tooltip|caption|page-dock|toast|content-report|crm|explain|dock)|#|\bytd-|\bytp-|\byt-|caption-window/;
// Rules about furigana and its words.
const SHADOW_STYLE_WORD_RE = /ruby|\brt\b|data-tsukeru-wrapper|analysis-word|srt-word|tsukeru-(?:known|learning|revealed|hidden)|data-jlpt|data-pos|data-surface|data-dict-form|ambiguous-reading/;
const SHADOW_COMPOUND_PARTS_RE = /^(?:\[[^\]]*\]|:not\((?:[^()]|\([^()]*\))*\)|\.[\w-]+)*/;

let shadowActive = false;
let shadowSettings = null;
const shadowRootSet = new Set();
const shadowVideoRoots = new Set();
const shadowObservers = new Map();
let shadowPendingScan = new Set();
let shadowPendingText = new Set();
const shadowUpgradeWaiting = new Set();
let shadowUpgradeTimer = 0;
let shadowUpgradeChecks = 0;
let shadowDrainTimer = 0;
let shadowDraining = false;
let shadowLightObserver = null;
let shadowStateObserver = null;
let shadowScrollBound = false;
// { css, attributes }: the rewritten rules and the page root attributes they read.
let shadowStyles = null;
let shadowStylesRequest = null;

/** The shadow roots that are watched now (their hosts still on the page). */
function trackedShadowRoots() {
  return Array.from(shadowRootSet).filter((root) => root.host?.isConnected);
}

function openShadowRootOf(element) {
  const root = element?.shadowRoot;
  return root && root.mode === 'open' ? root : null;
}

function isInShadowRoot(node) {
  const root = node?.getRootNode?.();
  return Boolean(root && root !== document && root.nodeType === 11 && root.host);
}

// ── Styles: content.css's furigana rules, rewritten for a shadow root ───────

/** A selector list split at its top-level commas. */
function splitSelectorList(text) {
  const parts = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      if (char === quote && text[i - 1] !== '\\') quote = '';
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '(' || char === '[') {
      depth += 1;
    } else if (char === ')' || char === ']') {
      depth -= 1;
    } else if (char === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts.filter(Boolean);
}

/**
 * One selector, for inside a shadow root: the page root and body conditions
 * (`:root[...]`, `body:not(.tsukeru-furigana-disabled)`) become conditions on
 * the root's host (`:host([...])`), whose attributes are copied from the page.
 * Returns the selector unchanged when it has no such conditions, or null when
 * it cannot apply inside (it styles the root itself, or reads other state).
 */
function shadowSelector(selector, attributes) {
  let rest = selector.trim();
  let host = '';
  let scoped = false;
  const rootMatch = rest.match(/^(?::root|html)(?![\w-])/);
  if (rootMatch) {
    rest = rest.slice(rootMatch[0].length);
    const parts = rest.match(SHADOW_COMPOUND_PARTS_RE)[0];
    host += parts;
    rest = rest.slice(parts.length);
    scoped = true;
  }
  const bodyMatch = rest.match(/^\s*body((?:\[[^\]]*\]|:not\((?:[^()]|\([^()]*\))*\)|\.[\w-]+)*)(?=[\s>+~]|$)/);
  if (bodyMatch) {
    host += bodyMatch[1].replace(new RegExp(`\\.${SHADOW_DISABLED_CLASS}(?![\\w-])`, 'g'), `[${SHADOW_DISABLED_ATTR}]`);
    rest = rest.slice(bodyMatch[0].length);
    scoped = true;
  }
  if (!scoped) return selector.trim();
  // Only Tsukeru's own state can be copied onto a host: no classes, no other attributes.
  if (/(^|[^\w-])\.[\w-]/.test(host.replace(/\[[^\]]*\]/g, ''))) return null;
  const names = [...host.matchAll(/\[([\w-]+)/g)].map((match) => match[1]);
  if (names.some((name) => !name.startsWith('data-tsukeru-'))) return null;
  // A rule for the page root itself (its variables) is inherited into shadow roots already.
  if (!/^[\s>+~]/.test(rest) || !/\S/.test(rest)) return null;
  names.forEach((name) => { if (name !== SHADOW_DISABLED_ATTR) attributes.add(name); });
  return `${host ? `:host(${host})` : ':host'}${rest}`;
}

/** A rule's selector list for inside a shadow root: only furigana rules, rewritten; '' when none apply. */
function shadowSelectorList(selectorText, attributes) {
  const kept = [];
  for (const selector of splitSelectorList(String(selectorText || ''))) {
    if (SHADOW_STYLE_SKIP_RE.test(selector) || !SHADOW_STYLE_WORD_RE.test(selector)) continue;
    const rewritten = shadowSelector(selector, attributes);
    if (rewritten) kept.push(rewritten);
  }
  return kept.join(', ');
}

function parsedStyleRules(cssText) {
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(cssText);
    return sheet.cssRules;
  } catch (_) {
    // A document without a window parses style elements too.
    const doc = document.implementation.createHTMLDocument('');
    const style = doc.createElement('style');
    style.textContent = cssText;
    doc.head.appendChild(style);
    return style.sheet?.cssRules || [];
  }
}

/** content.css's furigana rules for shadow roots, and the page root attributes they read. */
function buildShadowStyles(cssText) {
  const attributes = new Set();
  const visit = (rules) => {
    const out = [];
    for (const rule of Array.from(rules || [])) {
      if (rule.type === 1) {
        const selector = shadowSelectorList(rule.selectorText, attributes);
        if (selector) out.push(`${selector} { ${rule.style.cssText} }`);
      } else if (rule.type === 4) {
        const inner = visit(rule.cssRules);
        if (inner.length) out.push(`@media ${rule.media.mediaText} {\n${inner.join('\n')}\n}`);
      } else if (rule.type === 7) {
        out.push(rule.cssText);
      }
    }
    return out;
  };
  return { css: visit(parsedStyleRules(cssText)).join('\n'), attributes: [...attributes] };
}

function requestShadowStyles() {
  if (shadowStyles || shadowStylesRequest) return;
  shadowStylesRequest = Promise.resolve()
    .then(() => chrome.runtime.sendMessage({ action: 'getContentStyles' }))
    .then((response) => {
      if (typeof response?.css === 'string' && response.css) shadowStyles = buildShadowStyles(response.css);
    })
    .catch(() => {})
    .finally(() => {
      shadowStylesRequest = null;
      // Roots that got furigana meanwhile get their styles now.
      if (shadowStyles) trackedShadowRoots().filter((root) => root.querySelector('[data-tsukeru-wrapper="1"]')).forEach(styleShadowRoot);
    });
}

/** Copy the page's furigana state onto a root's host, where the rewritten rules read it. */
function syncShadowHost(root) {
  const host = root?.host;
  if (!host || !shadowStyles) return;
  const page = document.documentElement;
  for (const name of shadowStyles.attributes) {
    const value = page.getAttribute(name);
    if (value === null) host.removeAttribute(name);
    else if (host.getAttribute(name) !== value) host.setAttribute(name, value);
  }
  host.toggleAttribute(SHADOW_DISABLED_ATTR, Boolean(document.body?.classList.contains(SHADOW_DISABLED_CLASS)));
}

function syncShadowHosts() {
  for (const root of shadowRootSet) {
    if (root.querySelector(`style[${SHADOW_STYLE_ATTR}]`)) syncShadowHost(root);
  }
}

/** A root that got furigana: Tsukeru's furigana styles, once, and the page's state on its host. */
function styleShadowRoot(root) {
  if (!shadowStyles || !root?.host?.isConnected) return;
  if (!root.querySelector(`style[${SHADOW_STYLE_ATTR}]`)) {
    const style = document.createElement('style');
    style.setAttribute(SHADOW_STYLE_ATTR, '');
    style.textContent = shadowStyles.css;
    root.appendChild(style);
  }
  syncShadowHost(root);
}

// ── Finding and watching shadow roots ───────────────────────────────────────

function observeShadowRoot(root) {
  if (shadowObservers.has(root)) return;
  const observer = new MutationObserver(onShadowMutations);
  observer.observe(root, { childList: true, subtree: true, characterData: true });
  shadowObservers.set(root, observer);
}

/** Videos inside the page's web components (roots where one was seen). */
function shadowVideos() {
  const videos = [];
  for (const root of shadowVideoRoots) {
    if (root.host?.isConnected) videos.push(...root.querySelectorAll('video'));
  }
  return videos;
}

function onShadowMedia(event) {
  if (!(event.target instanceof HTMLVideoElement)) return;
  shadowVideoRoots.add(event.currentTarget);
  if (typeof onCaptionShadowMedia === 'function') onCaptionShadowMedia(event);
}

function trackShadowRoot(root) {
  if (!root || shadowRootSet.has(root) || shadowRootSet.size >= SHADOW_MAX_ROOTS) return;
  shadowRootSet.add(root);
  // Media events do not leave a component: pass them to the caption code (removed with the root itself).
  for (const type of ['playing', 'pause', 'ended', 'seeked']) root.addEventListener(type, onShadowMedia, true);
  const videos = root.querySelectorAll('video');
  if (videos.length) shadowVideoRoots.add(root);
  // One that was playing before its component was found.
  for (const video of videos) {
    if (!video.paused && typeof onCaptionShadowMedia === 'function') onCaptionShadowMedia({ type: 'playing', target: video });
  }
  if (shadowActive) observeShadowRoot(root);
  queueShadowScan(root);
}

/** An element: track its open shadow root, or wait for a custom element that is not defined yet. */
function inspectShadowHost(element) {
  const root = openShadowRootOf(element);
  if (root) trackShadowRoot(root);
  else if (String(element.localName || '').includes('-') && !element.matches(':defined')) waitForShadowUpgrade(element);
}

function findShadowHostsIn(element) {
  inspectShadowHost(element);
  if (!element.firstElementChild) return;
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_ELEMENT);
  let visited = 0;
  for (let node = walker.nextNode(); node && visited < SHADOW_SCAN_MAX_NODES; node = walker.nextNode()) {
    visited += 1;
    inspectShadowHost(node);
  }
}

/** Custom elements defined after they were added get their shadow root then: look again for a while. */
function waitForShadowUpgrade(element) {
  if (shadowUpgradeWaiting.size >= SHADOW_UPGRADE_MAX_ELEMENTS) return;
  shadowUpgradeWaiting.add(element);
  if (shadowUpgradeTimer) return;
  shadowUpgradeChecks = 0;
  shadowUpgradeTimer = setInterval(checkShadowUpgrades, SHADOW_UPGRADE_CHECK_MS);
}

function stopShadowUpgradeChecks() {
  if (shadowUpgradeTimer) clearInterval(shadowUpgradeTimer);
  shadowUpgradeTimer = 0;
  shadowUpgradeWaiting.clear();
}

function checkShadowUpgrades() {
  shadowUpgradeChecks += 1;
  for (const element of shadowUpgradeWaiting) {
    const root = element.isConnected ? openShadowRootOf(element) : null;
    if (root) trackShadowRoot(root);
    if (root || !element.isConnected || element.matches(':defined')) shadowUpgradeWaiting.delete(element);
  }
  if (!shadowActive || !shadowUpgradeWaiting.size || shadowUpgradeChecks >= SHADOW_UPGRADE_MAX_CHECKS) stopShadowUpgradeChecks();
}

function onShadowMutations(mutations) {
  if (!shadowActive) return;
  for (const mutation of mutations) {
    if (mutation.type === 'characterData') {
      if (!isManagedWrapperNode(mutation.target)) queueShadowScan(mutation.target);
      continue;
    }
    mutation.addedNodes?.forEach((node) => {
      if (isManagedWrapperNode(node) || node.nodeType === 1 && node.hasAttribute(SHADOW_STYLE_ATTR)) return;
      queueShadowScan(node);
    });
  }
}

function onShadowLightMutations(mutations) {
  if (!shadowActive) return;
  for (const mutation of mutations) {
    mutation.addedNodes?.forEach((node) => {
      if (node.nodeType !== 1 || isExtensionOwnedElement(node) || isManagedWrapperNode(node)) return;
      findShadowHostsIn(node);
    });
  }
}

/** The whole page once, in slices, for shadow roots that are already there. */
async function discoverShadowRoots(generation) {
  const start = document.body || document.documentElement;
  if (!start) return;
  const walker = document.createTreeWalker(start, NodeFilter.SHOW_ELEMENT);
  let count = 0;
  for (let element = walker.nextNode(); element; element = walker.nextNode()) {
    inspectShadowHost(element);
    count += 1;
    if (count % SHADOW_INITIAL_SLICE === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (!shadowActive || lifecycleGeneration !== generation) return;
    }
  }
}

// ── Processing text inside shadow roots ─────────────────────────────────────

function queueShadowScan(target) {
  if (!target) return;
  shadowPendingScan.add(target);
  scheduleShadowDrain();
}

/** Text inside a shadow root waits to be processed; nested hosts are tracked. Light DOM text is content-dom's. */
function scanShadowTarget(target) {
  if (target.nodeType === Node.TEXT_NODE) {
    if (isInShadowRoot(target) && JAPANESE_CHAR_RE.test(target.nodeValue || '')) shadowPendingText.add(target);
    return;
  }
  if (target.nodeType === 1) inspectShadowHost(target);
  const walker = document.createTreeWalker(target, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let visited = 0;
  for (let node = walker.nextNode(); node && visited < SHADOW_SCAN_MAX_NODES; node = walker.nextNode()) {
    visited += 1;
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.parentElement && JAPANESE_CHAR_RE.test(node.nodeValue || '')) shadowPendingText.add(node);
    } else {
      inspectShadowHost(node);
    }
  }
}

/** Waiting text near the viewport, in the order it was found; the rest waits for scrolling. */
function takeShadowTextNodes() {
  const nodes = [];
  const top = -SHADOW_NEAR_VIEWPORT_PX;
  const bottom = (window.innerHeight || 0) + SHADOW_NEAR_VIEWPORT_PX;
  let checked = 0;
  let more = false;
  for (const node of shadowPendingText) {
    if (checked >= SHADOW_MAX_PENDING_CHECKS) break;
    checked += 1;
    if (!node.isConnected || !node.parentElement || processedNodes.has(node)) {
      shadowPendingText.delete(node);
      continue;
    }
    if (processingQueue.has(node)) continue;
    const rect = node.parentElement.getBoundingClientRect();
    if (rect.bottom < top || rect.top > bottom) continue;
    if (nodes.length >= SHADOW_MAX_NODES_PER_DRAIN) {
      more = true;
      break;
    }
    shadowPendingText.delete(node);
    if (isProcessableTextNode(node)) nodes.push(node);
  }
  return { nodes, more };
}

function scheduleShadowDrain(delay = SHADOW_DRAIN_DELAY_MS) {
  if (!shadowActive || shadowDrainTimer || shadowDraining) return;
  shadowDrainTimer = setTimeout(() => {
    shadowDrainTimer = 0;
    drainShadowRoots();
  }, delay);
}

function onShadowInserted(wrapper) {
  styleShadowRoot(wrapper.getRootNode());
  applyWordStatesTo(wrapper);
}

async function drainShadowRoots() {
  if (!shadowActive || shadowDraining) return;
  shadowDraining = true;
  const generation = lifecycleGeneration;
  const isCurrent = () => shadowActive && isFuriganaActive && lifecycleGeneration === generation;
  let more = false;
  try {
    const targets = Array.from(shadowPendingScan);
    shadowPendingScan = new Set();
    for (const target of targets) {
      if (target.isConnected !== false) scanShadowTarget(target);
    }
    const taken = takeShadowTextNodes();
    more = taken.more;
    if (!taken.nodes.length) return;
    const operation = { token: Symbol('shadow'), generation, controller: new AbortController(), isCurrent };
    taken.nodes.forEach((node) => processingQueue.set(node, operation));
    try {
      const batches = buildBatches(taken.nodes);
      for (let i = 0; i < batches.length; i += 1) {
        if (!isCurrent()) return;
        const batch = batches[i];
        if (batch.oversizedNode) {
          await processOversizedNode(batch, shadowSettings, operation, { isCurrent, onInserted: onShadowInserted });
        } else {
          const response = await sendFuriganaWithRateLimitRetry({
            textContent: batch.payload,
            settings: shadowSettings,
          }, 3, isCurrent, operation.controller.signal);
          if (!isCurrent()) return;
          await applyBatchResult(batch, response.processedHTML, true, false,
            (node, index) => isCurrent() && isBatchTargetCurrent(batch, index),
            { signal: operation.controller.signal, operationIsCurrent: isCurrent, onInserted: onShadowInserted });
        }
        if (i < batches.length - 1) await delayWithAbort(batchDelay(batch.byteCount), operation.controller.signal);
      }
    } finally {
      taken.nodes.forEach((node) => {
        if (processingQueue.get(node) === operation) processingQueue.delete(node);
      });
    }
  } catch (error) {
    if (!error?.cancelled && !error?.rateLimitType) console.warn('Tsukeru: furigana inside a page component failed', error?.message);
  } finally {
    shadowDraining = false;
    if (shadowActive && (shadowPendingScan.size || more)) scheduleShadowDrain();
  }
}

function onShadowScroll() {
  if (shadowActive && shadowPendingText.size) scheduleShadowDrain(SHADOW_SCROLL_DRAIN_DELAY_MS);
}

// ── Lifecycle ────────────────────────────────────────────────────────────────

/** Furigana is on: watch the page's open shadow roots and process their text. */
function startShadowRoots(settings) {
  shadowSettings = settings;
  const body = document.body;
  if (!body) return;
  requestShadowStyles();
  if (shadowActive) {
    syncShadowHosts();
    return;
  }
  shadowActive = true;
  // After a clear that kept furigana on the page: the same roots, watched again, with the page's state.
  for (const root of shadowRootSet) {
    observeShadowRoot(root);
    queueShadowScan(root);
  }
  syncShadowHosts();
  shadowLightObserver = new MutationObserver(onShadowLightMutations);
  shadowLightObserver.observe(body, { childList: true, subtree: true });
  shadowStateObserver = new MutationObserver(syncShadowHosts);
  shadowStateObserver.observe(document.documentElement, { attributes: true });
  shadowStateObserver.observe(body, { attributes: true, attributeFilter: ['class'] });
  if (!shadowScrollBound) {
    shadowScrollBound = true;
    window.addEventListener('scroll', onShadowScroll, { capture: true, passive: true });
  }
  discoverShadowRoots(lifecycleGeneration);
}

/** Furigana was cleared but stays on the page, hidden: stop watching, and pass the hidden state to hosts. */
function stopShadowRoots() {
  shadowActive = false;
  if (shadowDrainTimer) clearTimeout(shadowDrainTimer);
  shadowDrainTimer = 0;
  shadowPendingScan = new Set();
  shadowPendingText = new Set();
  stopShadowUpgradeChecks();
  shadowLightObserver?.disconnect();
  shadowLightObserver = null;
  shadowStateObserver?.disconnect();
  shadowStateObserver = null;
  for (const observer of shadowObservers.values()) observer.disconnect();
  shadowObservers.clear();
  syncShadowHosts();
}

/** Full teardown: original text back, styles and copied attributes removed, nothing watched. */
function clearShadowRoots() {
  stopShadowRoots();
  for (const root of shadowRootSet) {
    root.querySelectorAll('[data-tsukeru-wrapper="1"]').forEach((wrapper) => {
      if (wrapper.parentElement?.closest('[data-tsukeru-wrapper="1"]')) return;
      const originalText = originalTextMap.get(wrapper) ?? wrapper.getAttribute('data-tsukeru-original') ?? wrapper.textContent ?? '';
      wrapper.replaceWith(document.createTextNode(originalText));
    });
    root.querySelectorAll('[data-tsukeru-processed]').forEach((element) => element.removeAttribute('data-tsukeru-processed'));
    root.querySelector(`style[${SHADOW_STYLE_ATTR}]`)?.remove();
    const host = root.host;
    if (host) {
      for (const name of shadowStyles?.attributes || []) host.removeAttribute(name);
      host.removeAttribute(SHADOW_DISABLED_ATTR);
    }
  }
  shadowRootSet.clear();
}
