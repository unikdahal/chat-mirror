import { createContext, Fragment, h, toChildArray } from 'preact';
import { useContext, useState } from 'preact/hooks';
import katex from 'katex';
import * as lucide from 'lucide';
import { DilContext } from './host.js';

const SvgContext = createContext(false);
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

const surfaces = {
  surface: 'var(--dl-surface)',
  'surface-secondary': 'var(--dl-surface-secondary)',
  'surface-tertiary': 'var(--dl-surface-tertiary)',
};

const radii = { sm: '6px', md: '9px', lg: '12px', full: '999px' };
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
  const { direction, background, radius, border, size, width, height, minHeight, flex, clip, padding } = props;
  const style = {
    ...flexStyle(props),
    '--dl-stack-gap': styleLength(space(props.gap)),
    flexDirection: direction === 'row' ? 'row' : undefined,
    width: size ?? width,
    height: size ?? height,
    minHeight,
    flex: flex == null ? undefined : String(flex),
    overflow: clip ? 'hidden' : undefined,
    background: surfaces[background] ?? background,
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

function themeInk(color) {
  return colors[color] ?? inkColors[color?.toLowerCase()] ?? color;
}

function borderInk(color) {
  const hex = /^([#][a-f0-9]{6})([a-f0-9]{2})$/i.exec(color);
  const ink = hex && inkColors[hex[1].toLowerCase()];
  if (ink) return `color-mix(in srgb, ${ink} ${parseInt(hex[2], 16) / 255 * 100}%, transparent)`;
  return themeInk(color) ?? 'var(--dl-border)';
}

function textStyle({ color, weight, tabularNums, textAlign, width }) {
  return {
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
  if (useContext(SvgContext)) return h('text', svgAttributes(props), children);
  return h('span', {
    class: props.inline ? 'dl-text dl-inline' : 'dl-text',
    'data-size': props.size,
    style: textStyle(props),
  }, children);
}

function Card({ gap, children }) {
  return h('div', { class: 'dl-card', style: { '--dl-stack-gap': styleLength(space(gap)) } }, children);
}

function Row({ children, ...props }) {
  return h('div', { class: 'dl-row', style: flexStyle(props) }, children);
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

function MathText({ value, block }) {
  const html = katex.renderToString(String(value ?? ''), { displayMode: !!block, throwOnError: false });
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
  textAnchor: 'text-anchor',
  vectorEffect: 'vector-effect',
};

function svgAttributes(props) {
  const attrs = {};
  for (const [name, value] of Object.entries(props)) attrs[svgAttributeNames[name] ?? name] = value;
  return attrs;
}

function Svg({ children, ...props }) {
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
    const fill = diagramPaint[props.fill?.toLowerCase()];
    const stroke = diagramPaint[props.stroke?.toLowerCase()];
    if (fill) {
      const opacity = Number(props.fillOpacity ?? 1);
      if (opacity >= 0.5) {
        attrs.fill = `var(--dl-diagram-${fill})`;
        attrs['fill-opacity'] = Math.max(0.8, opacity);
      } else if (opacity <= 0.45 && ['rect', 'circle', 'ellipse'].includes(tag)) {
        attrs['data-soft-fill'] = 'true';
      }
    }
    if (stroke) attrs.stroke = `var(--dl-ink-${stroke})`;
    if (props.fill == null && (tag === 'path' || tag === 'polyline') && props.stroke && props.stroke !== 'none') {
      attrs.fill = 'none';
    }
    if (tag === 'g' && Number(props.opacity) > 0) {
      attrs['data-dimmed'] = 'true';
      attrs.style = { '--dl-group-opacity': props.opacity };
    }
    return h(tag, attrs, children);
  };
}

function Table({ children }) {
  return h('div', { class: 'dl-table-scroll' },
    h('table', { class: 'dl-table' }, h('tbody', null, children)));
}

function TableCell({ align, header, colSpan, children }) {
  return h(header ? 'th' : 'td', { colSpan, 'data-align': align, style: { textAlign: align } }, children);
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
    style: boxStyle({
      ...props,
      align: props.align ?? (props.size != null ? 'center' : undefined),
      justify: props.justify ?? (props.size != null ? 'center' : undefined),
    }),
    'data-sized': props.size != null || undefined,
    'aria-label': props['aria-label'] ?? props.title,
    title: props.title,
    disabled: props.disabled,
    onClick: onClick && (() => onClick()),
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

function Checkbox({ checked, onChange, lineThrough, children }) {
  return h('label', { class: 'dl-choice' },
    h('input', { type: 'checkbox', checked, onChange: (event) => onChange?.(event.currentTarget.checked) }),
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
  }, h(RadioContext.Provider, { value: { value, onChange } }, children));
}

function Radio({ value, children }) {
  const group = useContext(RadioContext);
  return h('label', { class: 'dl-choice' },
    h('input', {
      type: 'radio',
      name: 'dl-choice',
      value,
      checked: group?.value === value,
      onChange: () => group?.onChange?.(value),
    }),
    h('span', null, children));
}

function Select({ options = [], value, onChange, ...props }) {
  return h('select', {
    class: 'dl-field dl-select',
    value,
    'aria-label': props['aria-label'],
    onChange: (event) => onChange?.(event.currentTarget.value),
  }, options.map((option) => h('option', { key: option.value, value: option.value }, option.label)));
}

function Input({ value, onChange, inputType = 'text', placeholder, invalid, ...props }) {
  return h('input', {
    class: 'dl-field',
    type: inputType, value, placeholder,
    'aria-label': props['aria-label'],
    'aria-invalid': invalid || undefined,
    onInput: (event) => onChange?.(event.currentTarget.value),
  });
}

const iconSizes = { xs: 12, sm: 16, md: 20, lg: 24, xl: 28, '2xl': 32 };
const iconAliases = {
  'alert-circle': 'circle-alert',
  'alert-triangle': 'triangle-alert',
  'check-circle': 'circle-check',
};

function Icon({ name, size = 'md', color }) {
  const key = (iconAliases[name] ?? name ?? '').replace(/(^|[-_\s])([a-z\d])/gi, (_, separator, letter) => letter.toUpperCase());
  const icon = lucide[key];
  const [, attrs, shapes] = Array.isArray(icon) ? icon : lucide.Dot;
  const dimension = iconSizes[size] ?? size;
  return h('svg', {
    ...attrs,
    class: 'dl-icon',
    width: dimension,
    height: dimension,
    style: textStyle({ color }),
    'aria-hidden': 'true',
    focusable: 'false',
  }, shapes.map(([tag, props], index) => h(tag, { ...props, key: index })));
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
  'grid-item': ({ children }) => h('div', { class: 'dl-grid-item' }, children),
  spacer: () => h('span', { class: 'dl-spacer', 'aria-hidden': 'true' }),
  divider: () => h('hr', { class: 'dl-divider' }),
  text: Text,
  title: Title,
  caption: Caption,
  bold: ({ children }) => h('strong', null, children),
  italic: ({ children }) => h('em', null, children),
  code: ({ children }) => h('code', { class: 'dl-code' }, children),
  label: Label,
  badge: Badge,
  list: ({ marker, children }) => h(marker === 'number' ? 'ol' : 'ul', { class: 'dl-list' }, children),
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
  table: Table,
  'table-row': ({ children }) => h('tr', null, children),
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
  icon: Icon,
  Cite,
  Link,
  FileCite,
  MemoryCite: () => h('span', { class: 'dl-chip dl-memory' }, 'memory'),
  __chatgptClientDefinedWidget: CodeWidget,
  Unknown: ({ __type, children }) => h('div', { 'data-dl-unknown': __type ?? '' }, children),
});
