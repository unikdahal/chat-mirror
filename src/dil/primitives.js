import { createContext, Fragment, h, toChildArray } from 'preact';
import { useContext, useState } from 'preact/hooks';
import * as lucide from 'lucide';
import { DilContext } from './host.js';

const SvgContext = createContext(false);
// Inside <mask>, paint is luminance data (white = show, black = hide): never theme it.
const MaskContext = createContext(false);
// Paint context for SVG shapes: 'marker' (arrowheads: use ink, they sit on the page) and
// 'outline' (inside a stroked <g> without a fill: unfilled shapes are outlines, not blobs).
const PaintContext = createContext(null);
const RadioContext = createContext(null);

const colors = {
  default: 'var(--dl-text)',
  secondary: 'var(--dl-muted)',
  primary: 'var(--dl-accent)',
  success: 'var(--dl-success)',
  danger: 'var(--dl-danger)',
};

const inkColors = {
  '#0d9488': 'var(--dl-ink-teal)',
  '#3b82f6': 'var(--dl-ink-blue)',
  '#d97706': 'var(--dl-ink-amber)',
  '#dc2626': 'var(--dl-ink-red)',
  '#64748b': 'var(--dl-ink-slate)',
  '#8b5cf6': 'var(--dl-ink-purple)',
};

const diagramPaint = {
  '#0d9488': 'teal',
  '#3b82f6': 'blue',
  '#d97706': 'amber',
  '#dc2626': 'red',
  '#64748b': 'slate',
  '#8b5cf6': 'purple',
  '#94a3b8': 'slate',
  '#db2777': 'pink',
};

/**
 * Any saturated mid-tone hex → nearest hue family, so palettes we have never
 * seen still get theme-aware ink (readable in light AND dark). Whites, blacks
 * and greys outside the mid range are left untouched.
 */
const familyCache = new Map();
/** Pastel hex (very light but clearly tinted, e.g. #fee2e2) → its hue family, else null. */
function pastelFamily(color) {
  const m = typeof color === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color);
  if (!m) return null;
  let hex = m[1];
  if (hex.length === 3) hex = [...hex].map((c) => c + c).join('');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const sat = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (l < 0.85 || l > 0.985 || sat < 0.3) return null;
  let hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  hue = (hue * 60 + 360) % 360;
  return hue < 15 || hue >= 345 ? 'red' : hue < 65 ? 'amber' : hue < 195 ? 'teal' : hue < 255 ? 'blue' : hue < 290 ? 'purple' : 'pink';
}

function hueFamily(color) {
  if (typeof color !== 'string') return null;
  const key = color.toLowerCase();
  if (familyCache.has(key)) return familyCache.get(key);
  let fam = null;
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(key);
  if (m) {
    let hex = m[1];
    if (hex.length === 3) hex = [...hex].map((c) => c + c).join('');
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const d = max - min;
    const sat = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
    if (sat < 0.3) {
      // Mid greys follow the theme; light/dark greys are deliberate contrast pairs.
      if (l > 0.3 && l < 0.7) fam = 'slate';
    } else if (l > 0.15 && l < 0.85) {
      {
        let hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
        hue = (hue * 60 + 360) % 360;
        fam = hue < 15 || hue >= 345 ? 'red' : hue < 65 ? 'amber' : hue < 195 ? 'teal' : hue < 255 ? 'blue' : hue < 290 ? 'purple' : 'pink';
      }
    }
  }
  familyCache.set(key, fam);
  return fam;
}

const surfaces = {
  surface: 'var(--dl-surface)',
  'surface-secondary': 'var(--dl-surface-secondary)',
  'surface-tertiary': 'var(--dl-surface-tertiary)',
};

const radii = { xs: '4px', sm: '6px', md: '9px', lg: '12px', xl: '16px', '2xl': '20px', full: '999px' };
const weights = { normal: 400, medium: 500, semibold: 600, bold: 700 };
const cornerNames = ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'];
const sides = ['top', 'right', 'bottom', 'left'];

function space(value) {
  return typeof value === 'number' ? value * 4 : value;
}

function flexAlignment(value) {
  return { start: 'flex-start', end: 'flex-end', between: 'space-between', around: 'space-around', evenly: 'space-evenly' }[value] ?? value;
}

function flexStyle({ gap, align, justify, wrap }) {
  return {
    gap: space(gap),
    alignItems: flexAlignment(align),
    justifyContent: flexAlignment(justify),
    flexWrap: wrap === true ? 'wrap' : wrap || undefined,
  };
}

function boxStyle(props) {
  const { direction, background, radius, border, size, width, height, minHeight, maxHeight, minWidth, maxWidth, flex, clip, scrollable, padding } = props;
  const style = {
    ...flexStyle(props),
    '--dl-stack-gap': styleLength(space(props.gap)),
    flexDirection: direction === 'row' ? 'row' : undefined,
    width: styleLength(size ?? width),
    height: styleLength(size ?? height),
    minHeight: styleLength(minHeight),
    maxHeight: styleLength(maxHeight),
    minWidth: styleLength(minWidth),
    maxWidth: styleLength(maxWidth),
    flex: flex == null ? undefined : String(flex),
    overflow: scrollable ? 'auto' : clip ? 'hidden' : undefined,
    background: surfaces[background] ?? background,
    // White on this fill below 3:1 → labels switch to near-black.
    '--dl-on-fill': props.theme === 'dark' ? '#fff' : hexLuminance(background) == null ? undefined : 1.05 / (hexLuminance(background) + 0.05) < 3 ? '#16202c' : '#fff',
    borderStyle: border ? 'solid' : undefined,
    borderWidth: border ? border.size ?? 1 : undefined,
    borderColor: border ? borderInk(border.color) : undefined,
  };

  if (radius && typeof radius === 'object') {
    for (const corner of cornerNames) {
      const value = radius[corner];
      if (value != null) style[`border${corner[0].toUpperCase()}${corner.slice(1)}Radius`] = radii[value] ?? value;
    }
  } else {
    style.borderRadius = radii[radius] ?? radius;
  }

  if (padding && typeof padding === 'object') {
    for (const side of sides) {
      if (padding[side] != null) style[`padding-${side}`] = styleLength(space(padding[side]));
    }
  } else {
    style.padding = space(padding);
  }

  return style;
}

function styleLength(value) {
  return typeof value === 'number' ? `${value}px` : value;
}

function hexLuminance(color) {
  const m = typeof color === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color);
  if (!m) return null;
  let hex = m[1];
  if (hex.length === 3) hex = [...hex].map((c) => c + c).join('');
  const lin = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return lin[0] * 0.2126 + lin[1] * 0.7152 + lin[2] * 0.0722;
}

const whiteInk = new Set(['white', '#fff', '#ffffff']);

function themeInk(color) {
  // White text on a painted segment: the segment decides (see --dl-on-fill in boxStyle).
  if (typeof color === 'string' && whiteInk.has(color.toLowerCase())) return 'var(--dl-on-fill, #fff)';
  const fam = colors[color] || inkColors[color?.toLowerCase()] ? null : hueFamily(color);
  return colors[color] ?? inkColors[color?.toLowerCase()] ?? (fam ? `var(--dl-ink-${fam})` : color);
}

function borderInk(color) {
  const hex = /^([#][a-f0-9]{6})([a-f0-9]{2})$/i.exec(color);
  const fam = hex && hueFamily(hex[1]);
  const ink = hex && (inkColors[hex[1].toLowerCase()] ?? (fam ? `var(--dl-ink-${fam})` : null));
  if (ink) return `color-mix(in srgb, ${ink} ${parseInt(hex[2], 16) / 255 * 100}%, transparent)`;
  return themeInk(color) ?? 'var(--dl-border)';
}

function textStyle({ color, weight, tabularNums, textAlign, width, preserveWhitespace, textDecoration, lineThrough }) {
  return {
    whiteSpace: preserveWhitespace ? 'pre-wrap' : undefined,
    textDecoration: lineThrough ? 'line-through' : textDecoration,
    color: themeInk(color),
    fontWeight: weights[weight] ?? weight,
    fontVariantNumeric: tabularNums ? 'tabular-nums' : undefined,
    textAlign,
    width,
  };
}

function textPrimitive(tag, className) {
  return ({ size, children, ...props }) => h(tag, {
    class: className,
    'data-size': size,
    style: textStyle(props),
  }, children);
}

const Title = textPrimitive('span', 'dl-title');
const Caption = textPrimitive('span', 'dl-caption');
const Label = textPrimitive('span', 'dl-label');

function Text({ children, ...props }) {
  if (useContext(SvgContext)) {
    const attrs = svgAttributes(props);
    const fam = typeof props.fill === 'string' && hueFamily(props.fill);
    if (fam) attrs.fill = `var(--dl-ink-${fam})`;
    // De-emphasised labels (fillOpacity ~0.4) read as disabled-but-legible, not invisible.
    if (Number(props.fillOpacity) < 0.62) attrs['fill-opacity'] = 0.62;
    if (Number(props.opacity) < 0.62) attrs.opacity = 0.62;
    return h('text', attrs, children);
  }
  return h('span', {
    class: props.inline ? 'dl-text dl-inline' : 'dl-text',
    'data-size': props.size,
    style: textStyle(props),
  }, children);
}

function Card({ gap, children }) {
  return h('div', { class: 'dl-card', style: { '--dl-stack-gap': styleLength(space(gap)) } }, children);
}

const boxOnlyProps = ['height', 'width', 'radius', 'clip', 'background', 'padding', 'minHeight', 'maxHeight', 'minWidth', 'flex', 'border', 'scrollable'];

/** 'dark' | 'light' | 'surface' | undefined — drives default text ink inside a painted box. */
function fillKind(background) {
  if (background == null) return undefined;
  if (surfaces[background]) return 'surface';
  const lum = hexLuminance(background);
  if (lum == null) return undefined;
  return 1.05 / (lum + 0.05) >= 3 ? 'dark' : 'light';
}

function Row({ children, ...props }) {
  // Rows can carry box styling too (e.g. a clipped, rounded stacked-bar track).
  const style = boxOnlyProps.some((k) => props[k] != null) ? { ...boxStyle(props), flexDirection: 'row' } : flexStyle(props);
  return h('div', { class: 'dl-row', 'data-boxed': style.flexDirection ? true : undefined, 'data-fill': style.flexDirection ? fillKind(props.background) : undefined, style }, children);
}

function Box({ children, ...props }) {
  // A fixed square box (`size`) is an icon/avatar tile: center its content and
  // never let the row squeeze it, unless the program asked for something else.
  if (props.size != null) {
    props = { ...props, align: props.align ?? 'center', justify: props.justify ?? 'center' };
  }
  const style = boxStyle(props);
  const fixed = props.size != null && props.flex == null;
  return h('div', {
    class: 'dl-box',
    'data-direction': props.direction,
    'data-fixed': fixed || undefined,
    'data-percent-width': typeof props.width === 'string' && props.width.endsWith('%') ? true : undefined,
    'data-fixed-height': props.height != null || undefined,
    'data-fill': props.theme === 'dark' ? 'dark' : fillKind(props.background),
    'data-dl-theme': props.theme === 'dark' ? 'dark' : undefined,
    style,
  }, children);
}

function Grid({ columns = 2, gap, children }) {
  return h('div', { class: 'dl-grid', style: {
    '--dl-grid-columns': Math.max(1, Number(columns) || 1),
    gap: space(gap),
  } }, children);
}

function Badge({ color, children }) {
  return h('span', { class: 'dl-badge', style: { '--dl-badge-ink': themeInk(color) } }, children);
}

// TeX → HTML. The build renders every formula a widget shows into program.tex, so the
// browser never needs KaTeX to hydrate; formulas computed from live state fall back to
// the renderer, which the client loads on first need (see setTexLoader).
let texRenderer = null;
let texLoader = null;
let texLoading = null;
const texWaiters = new Set();
export function setTexRenderer(fn) {
  texRenderer = fn;
  for (const wake of texWaiters) wake();
  texWaiters.clear();
}
export function setTexLoader(load) {
  texLoader = load;
}
export const texKey = (value, display) => `${display ? 'D' : 'I'}${value}`;
const escHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function MathText({ value, block }) {
  const ctx = useContext(DilContext);
  const [, wake] = useState(0);
  const tex = String(value ?? '');
  let html = ctx?.tex?.[texKey(tex, !!block)];
  if (html == null && texRenderer) html = texRenderer(tex, { display: !!block });
  if (html == null) {
    texWaiters.add(() => wake((n) => n + 1));
    if (texLoader && !texLoading) texLoading = texLoader();
    html = `<span class="tex-fallback">${escHtml(tex)}</span>`;
  }
  return h(block ? 'div' : 'span', {
    class: block ? 'dl-math dl-math-block' : 'dl-math',
    dangerouslySetInnerHTML: { __html: html },
  });
}

// SVG geometry keeps its attribute spelling, while presentation attributes use hyphens.
const svgAttributeNames = {
  clipPath: 'clip-path',
  clipRule: 'clip-rule',
  colorInterpolation: 'color-interpolation',
  dominantBaseline: 'dominant-baseline',
  fillOpacity: 'fill-opacity',
  textDecoration: 'text-decoration',
  fillRule: 'fill-rule',
  fontFamily: 'font-family',
  fontSize: 'font-size',
  fontWeight: 'font-weight',
  strokeDasharray: 'stroke-dasharray',
  strokeDashoffset: 'stroke-dashoffset',
  strokeLinecap: 'stroke-linecap',
  strokeLinejoin: 'stroke-linejoin',
  strokeMiterlimit: 'stroke-miterlimit',
  strokeOpacity: 'stroke-opacity',
  strokeWidth: 'stroke-width',
  markerEnd: 'marker-end',
  markerStart: 'marker-start',
  markerMid: 'marker-mid',
  markerWidth: 'markerWidth',
  markerHeight: 'markerHeight',
  stopColor: 'stop-color',
  stopOpacity: 'stop-opacity',
  textAnchor: 'text-anchor',
  vectorEffect: 'vector-effect',
};

function svgAttributes(props) {
  const attrs = {};
  for (const [name, value] of Object.entries(props)) attrs[svgAttributeNames[name] ?? name] = value;
  return attrs;
}

function Svg({ children, size, ...props }) {
  if (size != null) props = { ...props, width: props.width ?? size, height: props.height ?? size };
  return h('svg', {
    xmlns: 'http://www.w3.org/2000/svg',
    class: 'dl-svg',
    fill: 'currentColor',
    ...svgAttributes(props),
  }, h(SvgContext.Provider, { value: true }, children));
}

function svgPrimitive(tag) {
  return ({ children, ...props }) => {
    const attrs = svgAttributes(props);
    const inMask = useContext(MaskContext);
    const paint = useContext(PaintContext);
    if (inMask) return h(tag, attrs, children);
    const fill = diagramPaint[props.fill?.toLowerCase()] ?? hueFamily(props.fill);
    const stroke = diagramPaint[props.stroke?.toLowerCase()] ?? hueFamily(props.stroke);
    // Surface tokens ("surface", "surface-secondary"…) are box colours, not SVG colours.
    if (surfaces[props.fill]) attrs.fill = surfaces[props.fill];
    if (surfaces[props.stroke]) attrs.stroke = surfaces[props.stroke];
    if (fill && (paint === 'marker' || tag === 'g')) {
      // Arrowheads and group fills (which colour the group's text) are ink, not diagram fill.
      attrs.fill = `var(--dl-ink-${fill})`;
    } else if (fill) {
      const opacity = Number(props.fillOpacity ?? 1);
      const lum = hexLuminance(props.fill);
      if (opacity >= 0.5 && lum != null && 1.05 / (lum + 0.05) < 2.5) {
        // A light, bright fill (amber-400, yellow…) carries dark labels: keep it as authored.
      } else if (opacity >= 0.5) {
        attrs.fill = `var(--dl-diagram-${fill})`;
        attrs['fill-opacity'] = Math.max(0.8, opacity);
      } else if (opacity <= 0.45 && ['rect', 'circle', 'ellipse'].includes(tag)) {
        attrs['data-soft-fill'] = 'true';
        // A tint, not a fill: labels sit on it, so keep it light enough for body text.
        if (opacity > 0.3) attrs['fill-opacity'] = 0.3;
      }
    }
    const pastel = !fill && !paint && pastelFamily(props.fill);
    if (pastel && ['rect', 'circle', 'ellipse', 'polygon', 'path'].includes(tag)) {
      // Pastel background (#fee2e2…) = a tint: theme it so dark mode gets a dark tint, not a glare.
      // Opaque, like the authored pastel: shapes behind it (edges) must stay hidden.
      attrs.fill = `color-mix(in srgb, var(--dl-diagram-${pastel}) 16%, var(--dl-surface))`;
      if (props.fillOpacity != null) attrs['fill-opacity'] = props.fillOpacity;
      attrs['data-soft-fill'] = 'true';
    }
    if (stroke) attrs.stroke = `var(--dl-ink-${stroke})`;
    // Stroked shape without a fill = outline (slots, rings, frames), not a solid currentColor block.
    if (props.fill == null && tag !== 'g' && ((props.stroke && props.stroke !== 'none') || (paint === 'outline' && props.stroke == null))) {
      attrs.fill = 'none';
    }
    if (tag === 'g' && Number(props.opacity) > 0) {
      attrs['data-dimmed'] = 'true';
      attrs.style = { '--dl-group-opacity': props.opacity };
    }
    if (tag === 'g' && props.stroke && props.stroke !== 'none' && props.fill == null) {
      return h(tag, attrs, h(PaintContext.Provider, { value: 'outline' }, children));
    }
    if (tag === 'g' && props.fill != null && paint === 'outline') {
      return h(tag, attrs, h(PaintContext.Provider, { value: null }, children));
    }
    return h(tag, attrs, children);
  };
}

function Table({ columnSizing, children }) {
  // Equal columns must not squeeze below a readable width: wide tables scroll instead.
  const cols = Math.max(1, ...toChildArray(children).map((row) => toChildArray(row?.props?.children).length));
  return h('div', { class: 'dl-table-scroll' },
    h('table', { class: 'dl-table', 'data-sizing': columnSizing, style: { '--dl-cols': cols } }, h('tbody', null, children)));
}

function TableCell({ align, header, colSpan, width, padding, children }) {
  return h(header ? 'th' : 'td', { colSpan, 'data-align': align, style: { textAlign: align, width: styleLength(width), padding: padding == null ? undefined : styleLength(space(padding)) } }, children);
}

function Button({ onClick, variant = 'solid', color = 'primary', size, block, disabled, uniform, children, ...props }) {
  const content = toChildArray(children);
  const iconName = content.length === 1 && content[0]?.type === Icon ? content[0].props.name : undefined;
  const iconLabel = iconName?.replaceAll('-', ' ');
  return h('button', {
    class: 'dl-button',
    type: 'button',
    'data-variant': variant,
    'data-color': color,
    'data-size': size,
    'data-block': block || undefined,
    'data-uniform': uniform || undefined,
    'aria-label': props['aria-label'] ?? props.title ?? iconLabel,
    title: props.title,
    disabled,
    onClick: onClick && (() => onClick()),
  }, children);
}

function Pressable({ onClick, children, ...props }) {
  return h('button', {
    type: 'button',
    class: 'dl-pressable',
    'data-direction': props.direction,
    'data-fill': props.theme === 'dark' ? 'dark' : fillKind(props.background),
    'data-dl-theme': props.theme === 'dark' ? 'dark' : undefined,
    style: boxStyle({
      ...props,
      align: props.align ?? (props.size != null ? 'center' : undefined),
      justify: props.justify ?? (props.size != null ? 'center' : undefined),
    }),
    'data-sized': props.size != null || undefined,
    'aria-label': props['aria-label'] ?? props.title,
    title: props.title,
    disabled: props.disabled || undefined,
    'aria-disabled': props.disabled || undefined,
    onClick: onClick && (() => !props.disabled && onClick()),
  }, children);
}

function Slider({ min = 0, max = 100, step = 1, value, onChange, marks, ...props }) {
  const span = Number(max) - Number(min);
  const position = (point) => span ? Math.max(0, Math.min(1, (point - min) / span)) : 0;
  return h('div', { class: 'dl-slider', style: { '--dl-range-value': position(value ?? (Number(min) + Number(max)) / 2) } },
    h('input', {
      class: 'dl-range',
      type: 'range',
      min, max, step, value,
      disabled: props.disabled,
      'aria-label': props['aria-label'] ?? 'Value',
      onInput: (event) => onChange?.(event.currentTarget.valueAsNumber),
    }),
    marks?.length > 0 && h('div', { class: 'dl-slider-marks', 'aria-hidden': 'true' },
      marks.map(({ value: mark, label }) => {
        const fraction = position(mark);
        return h('span', {
          key: mark,
          class: 'dl-slider-mark',
          'data-edge': fraction === 0 ? 'start' : fraction === 1 ? 'end' : undefined,
          style: { insetInlineStart: `${fraction * 100}%` },
        }, label);
      })));
}

function SegmentedControl({ options = [], value, onChange, size, ...props }) {
  return h('div', { class: 'dl-segmented', role: 'group', 'aria-label': props['aria-label'], 'data-size': size },
    options.map((option) => h('button', {
      type: 'button',
      key: option.value,
      'aria-pressed': option.value === value,
      disabled: props.disabled || option.disabled,
      onClick: () => onChange?.(option.value),
    }, option.label)));
}

function Checkbox({ checked, onChange, lineThrough, disabled, children }) {
  return h('label', { class: 'dl-choice' },
    h('input', { type: 'checkbox', checked, disabled, onChange: (event) => onChange?.(event.currentTarget.checked) }),
    h('span', { class: checked && lineThrough ? 'dl-crossed' : undefined }, children));
}

function RadioGroup({ value, onChange, direction, children, ...props }) {
  // Form ownership scopes the shared radio name to this group, including separate SSR roots.
  return h('form', {
    class: 'dl-radio-group',
    'data-direction': direction,
    role: 'radiogroup',
    'aria-label': props['aria-label'],
    onSubmit: (event) => event.preventDefault(),
  }, h(RadioContext.Provider, { value: { value, onChange, disabled: props.disabled } }, children));
}

function Radio({ value, disabled, children }) {
  const group = useContext(RadioContext);
  return h('label', { class: 'dl-choice' },
    h('input', {
      type: 'radio',
      name: 'dl-choice',
      value,
      checked: group?.value === value,
      disabled: disabled || group?.disabled,
      onChange: () => group?.onChange?.(value),
    }),
    h('span', null, children));
}

function Select({ options = [], value, onChange, size, block, placeholder, disabled, ...props }) {
  const empty = value == null || value === '';
  const hasEmpty = options.some((option) => option.value === '');
  return h('select', {
    class: 'dl-field dl-select',
    'data-size': size,
    'data-block': block === false ? 'false' : undefined,
    'data-empty': placeholder && empty ? 'true' : undefined,
    value: empty && placeholder && !hasEmpty ? '' : value,
    disabled,
    'aria-label': props['aria-label'] ?? placeholder,
    onChange: (event) => onChange?.(event.currentTarget.value),
  },
  placeholder && !hasEmpty && h('option', { value: '', disabled: true, hidden: true }, placeholder),
  options.map((option) => h('option', { key: option.value, value: option.value, disabled: option.disabled }, option.label)));
}

function Textarea({ value, onChange, rows = 3, placeholder, ...props }) {
  return h('textarea', {
    class: 'dl-field dl-textarea',
    rows,
    value,
    placeholder,
    'aria-label': props['aria-label'],
    onInput: (event) => onChange?.(event.currentTarget.value),
  });
}

function Input({ value, onChange, inputType = 'text', placeholder, invalid, size, ...props }) {
  return h('input', {
    class: 'dl-field',
    'data-size': size,
    type: inputType, value, placeholder,
    'aria-label': props['aria-label'],
    'aria-invalid': invalid || undefined,
    onInput: (event) => onChange?.(event.currentTarget.value),
  });
}

const iconSizes = { xs: 12, sm: 16, md: 20, lg: 24, xl: 28, '2xl': 32, '3xl': 40, '4xl': 48 };
const iconAliases = {
  'alert-circle': 'circle-alert',
  'alert-triangle': 'triangle-alert',
  'check-circle': 'circle-check',
};

function Icon({ name, size, color, inline }) {
  size ??= inline ? '1em' : 'md';
  const key = (iconAliases[name] ?? name ?? '').replace(/(^|[-_\s])([a-z\d])/gi, (_, separator, letter) => letter.toUpperCase());
  const icon = lucide[key];
  const [, attrs, shapes] = Array.isArray(icon) ? icon : lucide.Dot;
  const dimension = iconSizes[size] ?? size;
  return h('svg', {
    ...attrs,
    class: inline ? 'dl-icon dl-icon-inline' : 'dl-icon',
    width: dimension,
    height: dimension,
    style: textStyle({ color }),
    'aria-hidden': 'true',
    focusable: 'false',
  }, shapes.map(([tag, props], index) => h(tag, { ...props, key: index })));
}

/** ChatGPT's flashcard deck: tap to flip, step through, mark what you know. */
/** useState that survives reloads through the widget's persist store (cleared by Reset activities). */
function usePersisted(key, initial) {
  const persist = useContext(DilContext)?.persist;
  const [value, setValue] = useState(() => {
    const saved = key && persist ? persist.get(key) : undefined;
    return saved !== undefined ? saved : initial;
  });
  const set = (next) => setValue((prev) => {
    const v = typeof next === 'function' ? next(prev) : next;
    if (key && persist) persist.set(key, v);
    return v;
  });
  return [value, set];
}

// The build collects every flashcard deck it renders (the library review deck uses them).
let flashcardSink = null;
export function setFlashcardSink(fn) {
  flashcardSink = fn;
}

function LearningFlashcards({ title, cards, __resolutionId }) {
  const deck = (Array.isArray(cards) ? cards : [])
    .map((c) => (Array.isArray(c) ? { front: c[0], back: c[1] } : c))
    .filter((c) => c && (c.front != null || c.back != null));
  flashcardSink?.({ title, deck });
  const id = `flashcards:${__resolutionId ?? title ?? ''}`;
  const [index, setIndex] = usePersisted(`${id}:index`, 0);
  const [flipped, setFlipped] = useState(false);
  const [knownList, setKnownList] = usePersisted(`${id}:known`, []);
  const known = new Set(knownList);
  if (!deck.length) return title ? h('div', { class: 'dl-flash' }, h('span', { class: 'dl-title' }, title)) : null;
  const i = Math.min(index, deck.length - 1);
  const card = deck[i];
  const go = (to) => { setIndex((to + deck.length) % deck.length); setFlipped(false); };
  const mark = (ok) => {
    setKnownList((prev) => { const next = new Set(prev); if (ok) next.add(i); else next.delete(i); return [...next]; });
    go(i + 1);
  };
  const side = flipped ? 'Answer' : 'Question';
  return h('div', { class: 'dl-flash' },
    h('div', { class: 'dl-flash-head' },
      title && h('span', { class: 'dl-title', 'data-size': 'md' }, title),
      h('span', { class: 'dl-flash-count', 'aria-live': 'polite' }, `${i + 1} / ${deck.length}`, h('span', null, ` · ${known.size} known`))),
    h('div', { class: 'dl-flash-progress', 'aria-hidden': 'true' }, h('span', { style: { inlineSize: `${(known.size / deck.length) * 100}%` } })),
    h('button', {
      type: 'button',
      class: 'dl-flash-card',
      'data-flipped': flipped || undefined,
      'data-known': known.has(i) || undefined,
      'aria-label': `${side}, card ${i + 1} of ${deck.length}. Activate to ${flipped ? 'show the question' : 'reveal the answer'}.`,
      onClick: () => setFlipped((f) => !f),
      onKeyDown: (e) => {
        if (e.key === 'ArrowRight') { e.preventDefault(); go(i + 1); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); go(i - 1); }
      },
    },
      h('span', { class: 'dl-flash-side' }, side),
      h('span', { class: 'dl-flash-text' }, flipped ? card.back : card.front),
      h('span', { class: 'dl-flash-hint' }, flipped ? 'Tap to see the question' : 'Tap to reveal the answer')),
    h('div', { class: 'dl-flash-actions' },
      h(Button, { variant: 'outline', color: 'secondary', onClick: () => go(i - 1), 'aria-label': 'Previous card' }, h(Icon, { name: 'chevron-left', size: 'sm' })),
      h(Button, { variant: 'outline', color: 'secondary', onClick: () => mark(false) }, 'Review again'),
      h(Button, { variant: 'solid', color: 'primary', onClick: () => mark(true) }, 'Know it'),
      h(Button, { variant: 'outline', color: 'secondary', onClick: () => go(i + 1), 'aria-label': 'Next card' }, h(Icon, { name: 'chevron-right', size: 'sm' }))));
}

function externalUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed : null;
  } catch {
    return null;
  }
}

function externalLink(url, props, children) {
  return h('a', { href: url.href, target: '_blank', rel: 'noopener noreferrer', ...props }, children);
}

function hostname(url) {
  return url?.hostname.replace(/^www\./, '');
}

function imageSrc(src) {
  return typeof src === 'string' && /^(data:image\/|https:\/\/)/.test(src) ? src : null;
}

function ratio(value) {
  const m = /^(\d+(?:\.\d+)?)\s*[:/]\s*(\d+(?:\.\d+)?)$/.exec(String(value ?? ''));
  return m ? `${m[1]} / ${m[2]}` : undefined;
}

function Figure({ image, aspectRatio, fit, query, width }) {
  const src = imageSrc(image?.src);
  const page = externalUrl(image?.page);
  // A definite width (not just max-width): inside a flex row the frame would otherwise
  // collapse to 0px until the lazy image loads.
  const outer = width ? { inlineSize: width, maxInlineSize: '100%', flex: 'none' } : undefined;
  const frame = h('span', {
    class: 'dl-image',
    'data-fit': fit === 'contain' ? 'contain' : 'cover',
    style: { aspectRatio: ratio(aspectRatio) ?? (image?.w && image?.h ? `${image.w} / ${image.h}` : '4 / 3'), ...(page ? null : outer) },
  }, src
    ? h('img', { src, alt: image.alt || query || '', loading: 'lazy', decoding: 'async' })
    : h('span', { class: 'dl-image-missing' }, query || 'Image unavailable'));
  return page ? externalLink(page, { class: 'dl-image-link', title: image.alt || hostname(page), style: outer }, frame) : frame;
}

function AsyncImage({ __resolutionId, aspectRatio, maxWidth, fit, query }) {
  const result = useContext(DilContext)?.components?.[__resolutionId];
  return h(Figure, { image: result?.images?.[0], aspectRatio, fit, query, width: maxWidth ? styleLength(maxWidth) : undefined });
}

function AsyncImageGroup({ __resolutionId, aspectRatio, layout, query }) {
  const images = useContext(DilContext)?.components?.[__resolutionId]?.images ?? [];
  if (!images.length) return h(Figure, { aspectRatio, query });
  return h('div', { class: 'dl-image-group', 'data-layout': layout || 'grid', 'data-count': Math.min(images.length, 5) },
    images.slice(0, 5).map((image, i) => h(Figure, { key: i, image, aspectRatio: layout === 'bento' ? undefined : aspectRatio, query })));
}

function Cite({ __resolutionId }) {
  const items = useContext(DilContext)?.components?.[__resolutionId]?.items ?? [];
  const first = items[0];
  const url = externalUrl(first?.url);
  const label = first?.label || hostname(url) || 'source';
  const chipText = items.length > 1 ? `${label} +${items.length - 1}` : label;
  if (!items.length) return h('span', { class: 'dl-chip' }, chipText);

  return h('span', { class: 'dl-citation' },
    url
      ? externalLink(url, { class: 'dl-chip' }, chipText)
      : h('span', { class: 'dl-chip', tabIndex: 0 }, chipText),
    h('span', { class: 'dl-cite-popover' }, items.map((item, index) => {
      const itemUrl = externalUrl(item.url);
      const title = item.title || item.label || hostname(itemUrl) || 'Source';
      return h('span', { class: 'dl-cite-item', key: index },
        itemUrl ? externalLink(itemUrl, { class: 'dl-cite-title' }, title) : h('span', { class: 'dl-cite-title' }, title),
        item.snippet && h('span', { class: 'dl-cite-snippet' }, item.snippet));
    })));
}

function Link({ url, __resolutionId, children }) {
  const item = useContext(DilContext)?.components?.[__resolutionId];
  const target = externalUrl(item?.url ?? url);
  if (!target) return h('span', null, children);

  const domain = item?.domain || hostname(target);
  const label = children ?? item?.title ?? domain;
  return externalLink(target, { class: 'dl-link' }, [
    label,
    domain && label !== domain && h('span', { class: 'dl-link-domain' }, domain),
  ]);
}

function FileCite({ __resolutionId, line_range_start: start, line_range_end: end }) {
  const item = useContext(DilContext)?.components?.[__resolutionId];
  const [first, last] = item?.pages ?? [];
  const range = (from, to) => to != null && to !== from ? `${from}–${to}` : from;
  const locator = first != null ? `p.${range(first, last)}` : start != null ? `lines ${range(start, end)}` : '';
  return h('span', { class: 'dl-chip dl-file-cite' },
    h(Icon, { name: 'file-text', size: 'xs' }),
    h('span', null, item?.file || 'File', locator && ` ${locator}`));
}

function CodeWidget({ invocationId }) {
  const ctx = useContext(DilContext);
  const block = ctx?.codeBlocks?.[ctx.cdw?.[invocationId]];
  const [status, setStatus] = useState('Copy');
  if (!block) return null;

  const { lang, code, html } = block;
  const copy = async () => {
    try {
      await globalThis.navigator.clipboard.writeText(code);
      setStatus('Copied');
    } catch {
      setStatus('Copy failed');
    }
  };

  return h('div', { class: 'dl-code-widget' },
    h('div', { class: 'dl-code-header' },
      h('span', null, lang || 'Plain text'),
      h(Button, { size: 'sm', variant: 'ghost', color: 'secondary', onClick: copy },
        h(Icon, { name: status === 'Copied' ? 'check' : 'copy', size: 'xs' }),
        h('span', { 'aria-live': 'polite' }, status))),
    h('pre', null, html != null
      ? h('code', { dangerouslySetInnerHTML: { __html: html } })
      : h('code', null, code)));
}

export const primitives = Object.assign(Object.create(null), {
  Fragment,
  Component: Fragment,
  card: Card,
  row: Row,
  box: Box,
  grid: Grid,
  'grid-item': ({ span, children }) => h('div', { class: 'dl-grid-item', style: span > 1 ? { gridColumn: `span ${span}` } : undefined }, children),
  spacer: () => h('span', { class: 'dl-spacer', 'aria-hidden': 'true' }),
  divider: ({ color }) => h('hr', { class: 'dl-divider', 'data-color': color }),
  blockquote: ({ children }) => h('blockquote', { class: 'dl-quote' }, children),
  text: Text,
  title: Title,
  caption: Caption,
  bold: ({ children }) => h('strong', null, children),
  italic: ({ children }) => h('em', null, children),
  code: ({ children }) => h('code', { class: 'dl-code' }, children),
  label: Label,
  badge: Badge,
  list: ({ marker, connector, gap, children }) =>
    h(marker === 'number' ? 'ol' : 'ul', {
      class: 'dl-list',
      'data-connector': connector,
      'data-marker': marker,
      style: gap != null ? { '--dl-list-gap': `${space(gap)}px` } : undefined,
    }, children),
  'list-item': ({ children }) => h('li', null, children),
  math: MathText,
  svg: Svg,
  g: svgPrimitive('g'),
  rect: svgPrimitive('rect'),
  circle: svgPrimitive('circle'),
  ellipse: svgPrimitive('ellipse'),
  line: svgPrimitive('line'),
  path: svgPrimitive('path'),
  polyline: svgPrimitive('polyline'),
  polygon: svgPrimitive('polygon'),
  defs: ({ children }) => h('defs', null, children),
  clipPath: ({ children, ...props }) => h('clipPath', svgAttributes(props), children),
  mask: ({ children, ...props }) => h('mask', svgAttributes(props), h(MaskContext.Provider, { value: true }, children)),
  marker: ({ children, ...props }) => h('marker', svgAttributes(props), h(PaintContext.Provider, { value: 'marker' }, children)),
  linearGradient: ({ children, ...props }) => h('linearGradient', svgAttributes(props), children),
  stop: (props) => h('stop', svgAttributes(props)),
  tspan: ({ children, ...props }) => {
    const attrs = svgAttributes(props);
    const fam = typeof props.fill === 'string' && hueFamily(props.fill);
    if (fam) attrs.fill = `var(--dl-ink-${fam})`;
    return h('tspan', attrs, children);
  },
  table: Table,
  // A header row renders its cells as <th>.
  'table-row': ({ header, children }) => h('tr', { 'data-header': header || undefined },
    header ? toChildArray(children).map((c) => (c?.type === TableCell ? h(TableCell, { ...c.props, header: true }) : c)) : children),
  'table-cell': TableCell,
  button: Button,
  pressable: Pressable,
  slider: Slider,
  'segmented-control': SegmentedControl,
  checkbox: Checkbox,
  'radio-group': RadioGroup,
  radio: Radio,
  select: Select,
  input: Input,
  textarea: Textarea,
  icon: Icon,
  Cite,
  Link,
  FileCite,
  MemoryCite: () => h('span', { class: 'dl-chip dl-memory' }, 'memory'),
  AsyncImage,
  AsyncImageGroup,
  LearningFlashcards,
  // Entity reference (book, person, place…): ChatGPT shows the name with a hover card; we keep the name.
  Entity: ({ value, disambig, children }) => h('span', { class: 'dl-entity', title: disambig || undefined }, value ?? children),
  // Any other model component we have never seen: show its text instead of crashing.
  UnknownComponent: ({ value, label, title, children }) => h('span', { class: 'dl-entity' }, children ?? value ?? label ?? title ?? null),
  __chatgptClientDefinedWidget: CodeWidget,
  Unknown: ({ __type, children }) => h('div', { 'data-dl-unknown': __type ?? '' }, children),
});
