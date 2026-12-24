/**
 * Elements a generated diagram never contains; any of them means something is wrong. The animation elements
 * can rewrite an attribute after the check (`<set attributeName="href" to="javascript:...">`).
 */
const BLOCKED_ELEMENTS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'animate',
  'animatemotion',
  'animatetransform',
  'set',
]);

/** CSS that reaches outside the document: `@import`, or `url()` to anything but a `#fragment`. */
const EXTERNAL_CSS = /@import|url\(\s*(?!['"]?\s*#)/i;

export type GuardResult = { ok: true; node: SVGSVGElement } | { ok: false; reason: string };

/**
 * Defence in depth for SVG that someone else produced.
 * The string is parsed as XML and rejected when it holds `script`, `foreignObject`, `iframe`, an `on*`
 * attribute, or an `href`/`xlink:href` that isn't a `#fragment`, or CSS that imports or loads a URL. On success the parsed node is adopted
 * into `target`'s document: callers insert that node and never put the string into `innerHTML`.
 */
export function guardSvg(svg: string, target: Document = document): GuardResult {
  let parsed: Document;
  try {
    parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
  } catch (error) {
    return { ok: false, reason: `parse failed: ${String(error)}` };
  }
  const root = parsed.documentElement;
  if (!root || parsed.getElementsByTagName('parsererror').length > 0) {
    return { ok: false, reason: 'svg is not well-formed' };
  }
  if (root.localName !== 'svg') return { ok: false, reason: 'not an svg document' };
  for (const el of [root, ...root.querySelectorAll('*')]) {
    const name = el.localName.toLowerCase();
    if (BLOCKED_ELEMENTS.has(name)) return { ok: false, reason: `<${name}> element` };
    if (name === 'style' && EXTERNAL_CSS.test(el.textContent ?? '')) {
      return { ok: false, reason: '<style> reaches outside the diagram' };
    }
    for (const attr of el.attributes) {
      const attrName = attr.name.toLowerCase();
      if (attrName.startsWith('on')) return { ok: false, reason: `${attr.name} attribute` };
      if (attrName === 'style' && EXTERNAL_CSS.test(attr.value)) {
        return { ok: false, reason: 'style attribute reaches outside the diagram' };
      }
      if (attr.localName.toLowerCase() === 'href' && !attr.value.trim().startsWith('#')) {
        return { ok: false, reason: `${attr.name} to ${attr.value.slice(0, 40)}` };
      }
    }
  }
  return { ok: true, node: target.adoptNode(root) as unknown as SVGSVGElement };
}
