/**
 * مولّد CSS مضمّن خالٍ من التبعيات الخارجية (Zero-Dependency Offline Tailwind Compiler)
 * — يستخرج جميع كلاسات Tailwind المستخدمة فعلياً في frontend/index.html
 * — يولّد ورقة CSS مضغوطة تشمل Preflight + Utilities + Breakpoints (sm/md/lg) + hover
 * — يتحقق من تغطية 100% من الكلاسات المستخدمة دون الحاجة إلى cdn.tailwindcss.com
 */

const COLORS = {
  white: '#ffffff',
  black: '#000000',
  current: 'currentColor',
  transparent: 'transparent',
  'stone-900': '#1c1917',
  'amber-400': '#fbbf24',
  'amber-500': '#f59e0b',
  'amber-600': '#d97706',
  'amber-700': '#b45309',
  'emerald-500': '#10b981',
  'emerald-600': '#059669',
  'emerald-700': '#047857',
  'red-500': '#ef4444',
  'red-600': '#dc2626',
  'rose-500': '#f43f5e',
  'rose-700': '#be123c',
  'orange-50': '#fff7ed',
};

const SPACING = {
  '0': '0px', '0.5': '0.125rem', '1': '0.25rem', '1.5': '0.375rem',
  '2': '0.5rem', '2.5': '0.625rem', '3': '0.75rem', '3.5': '0.875rem',
  '4': '1rem', '5': '1.25rem', '6': '1.5rem', '7': '1.75rem', '8': '2rem',
  '9': '2.25rem', '10': '2.5rem', '12': '3rem', '16': '4rem', '20': '5rem',
  '24': '6rem', '28': '7rem', '36': '9rem', '48': '12rem', '60': '15rem', '64': '16rem',
};

const MAX_W = {
  sm: '24rem', md: '28rem', lg: '32rem', xl: '36rem', '2xl': '42rem',
  '3xl': '48rem', '4xl': '56rem', '5xl': '64rem', full: '100%',
};

const FONT_SIZE = {
  xs: ['0.75rem', '1rem'],
  sm: ['0.875rem', '1.25rem'],
  base: ['1rem', '1.5rem'],
  lg: ['1.125rem', '1.75rem'],
  xl: ['1.25rem', '1.75rem'],
  '2xl': ['1.5rem', '2rem'],
  '3xl': ['1.875rem', '2.25rem'],
};

const RADIUS = {
  '': '0.25rem', none: '0px', sm: '0.125rem', md: '0.375rem',
  lg: '0.5rem', xl: '0.75rem', '2xl': '1rem', '3xl': '1.5rem', full: '9999px',
};

const BREAKPOINTS = { sm: '640px', md: '768px', lg: '1024px' };

const IGNORE_TOKENS = new Set([
  ':', 'admin', 'calc', 'crm', 'expenses', 'front', 'inventory',
  'invoices', 'manage', 'orders', 'reports', 'active', 'show', 'dark', 'privacy-masked',
]);

function cssEscape(cls) {
  return cls.replace(/([^a-zA-Z0-9_-])/g, '\\$1');
}

function hexToRgba(hex, alphaPct) {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${Number(alphaPct) / 100})`;
}

function resolveColor(token) {
  let base = token;
  let alpha = null;
  const slash = token.lastIndexOf('/');
  if (slash > 0 && /^\d+$/.test(token.slice(slash + 1))) {
    base = token.slice(0, slash);
    alpha = token.slice(slash + 1);
  }
  if (base.startsWith('[') && base.endsWith(']')) {
    const inner = base.slice(1, -1);
    if (alpha !== null) {
      if (inner.startsWith('#')) return hexToRgba(inner, alpha);
      return `color-mix(in srgb, ${inner} ${alpha}%, transparent)`;
    }
    return inner;
  }
  const hex = COLORS[base];
  if (!hex) return null;
  if (alpha !== null && hex.startsWith('#')) return hexToRgba(hex, alpha);
  return hex;
}

function resolveSize(token) {
  if (token === 'full') return '100%';
  if (token === 'auto') return 'auto';
  if (token === 'dvh') return '100dvh';
  if (token === '1/2') return '50%';
  if (token.startsWith('[') && token.endsWith(']')) return token.slice(1, -1);
  return SPACING[token] || null;
}

function compileSingleUtility(util) {
  // Static 1-to-1 rules
  const statics = {
    block: 'display:block',
  table: 'display:table',
  'border-collapse': 'border-collapse:collapse',
  'align-middle': 'vertical-align:middle',
    'inline-block': 'display:inline-block',
    inline: 'display:inline',
    flex: 'display:flex',
    'inline-flex': 'display:inline-flex',
    grid: 'display:grid',
    hidden: 'display:none',
    relative: 'position:relative',
    absolute: 'position:absolute',
    fixed: 'position:fixed',
    sticky: 'position:sticky',
    'inset-0': 'inset:0px',
    'flex-1': 'flex:1 1 0%',
    'flex-col': 'flex-direction:column',
    'flex-row': 'flex-direction:row',
    'flex-wrap': 'flex-wrap:wrap',
    'shrink-0': 'flex-shrink:0',
    'items-start': 'align-items:flex-start',
    'items-center': 'align-items:center',
    'items-end': 'align-items:flex-end',
    'justify-start': 'justify-content:flex-start',
    'justify-center': 'justify-content:center',
    'justify-end': 'justify-content:flex-end',
    'justify-between': 'justify-content:space-between',
    'aspect-square': 'aspect-ratio:1 / 1',
    'object-cover': 'object-fit:cover',
    'overflow-hidden': 'overflow:hidden',
    'overflow-x-auto': 'overflow-x:auto',
    'overflow-y-auto': 'overflow-y:auto',
    'cursor-pointer': 'cursor:pointer',
    'cursor-not-allowed': 'cursor:not-allowed',
    'pointer-events-none': 'pointer-events:none',
    'font-semibold': 'font-weight:600',
    'font-bold': 'font-weight:700',
    'font-mono': "font-family:'JetBrains Mono',ui-monospace,monospace",
    'leading-tight': 'line-height:1.25',
    'leading-relaxed': 'line-height:1.625',
    'text-center': 'text-align:center',
    'text-right': 'text-align:right',
    'line-through': 'text-decoration-line:line-through',
    truncate: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap',
    'whitespace-nowrap': 'white-space:nowrap',
    'whitespace-pre-line': 'white-space:pre-line',
    shadow: 'box-shadow:0 1px 3px 0 rgba(0,0,0,0.1),0 1px 2px -1px rgba(0,0,0,0.1)',
    'backdrop-blur': 'backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px)',
    'backdrop-blur-sm': 'backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px)',
    transition: 'transition-property:color,background-color,border-color,opacity,transform;transition-timing-function:cubic-bezier(0.4,0,0.2,1);transition-duration:150ms',
    '-translate-y-1/2': 'transform:translateY(-50%)',
    border: 'border-width:1px;border-style:solid',
    'border-2': 'border-width:2px;border-style:solid',
    'border-t': 'border-top-width:1px;border-top-style:solid',
    'border-b': 'border-bottom-width:1px;border-bottom-style:solid',
    'border-l': 'border-left-width:1px;border-left-style:solid',
    'border-r-4': 'border-right-width:4px;border-right-style:solid',
    'mx-auto': 'margin-left:auto;margin-right:auto',
    'col-span-full': 'grid-column:1 / -1',
  };
  if (statics[util]) return { decl: statics[util] };

  let m;
  // Grid cols & col-span
  if ((m = util.match(/^grid-cols-(\d+)$/))) {
    return { decl: `grid-template-columns:repeat(${m[1]},minmax(0,1fr))` };
  }
  if ((m = util.match(/^col-span-(\d+)$/))) {
    return { decl: `grid-column:span ${m[1]} / span ${m[1]}` };
  }
  // z-index & opacity
  if ((m = util.match(/^z-(\d+)$/))) return { decl: `z-index:${m[1]}` };
  if ((m = util.match(/^opacity-(\d+)$/))) return { decl: `opacity:${Number(m[1]) / 100}` };

  // Positioning: top/bottom/right/left
  if ((m = util.match(/^(top|bottom|right|left)-(.+)$/))) {
    const v = resolveSize(m[2]);
    if (v) return { decl: `${m[1]}:${v}` };
  }

  // Width / Height / Min / Max
  if ((m = util.match(/^(w|h|min-w|min-h|max-h)-(.+)$/))) {
    const map = { w: 'width', h: 'height', 'min-w': 'min-width', 'min-h': 'min-height', 'max-h': 'max-height' };
    const v = resolveSize(m[2]);
    if (v) return { decl: `${map[m[1]]}:${v}` };
  }
  if ((m = util.match(/^max-w-(.+)$/))) {
    const v = m[1].startsWith('[') && m[1].endsWith(']') ? m[1].slice(1, -1) : MAX_W[m[1]];
    if (v) return { decl: `max-width:${v}` };
  }

  // Gap
  if ((m = util.match(/^gap-(x-|y-)?(.+)$/))) {
    const v = SPACING[m[2]];
    if (v) {
      if (m[1] === 'x-') return { decl: `column-gap:${v}` };
      if (m[1] === 'y-') return { decl: `row-gap:${v}` };
      return { decl: `gap:${v}` };
    }
  }

  // space-y-*
  if ((m = util.match(/^space-y-(.+)$/))) {
    const v = SPACING[m[1]];
    if (v) return { childSuffix: ' > :not([hidden]) ~ :not([hidden])', decl: `margin-top:${v}` };
  }

  // Padding & Margin (including negative -ml-2, -my-2)
  if ((m = util.match(/^(-)?(p|m)(x|y|t|b|l|r)?-(.+)$/))) {
    const neg = m[1] ? '-' : '';
    const prop = m[2] === 'p' ? 'padding' : 'margin';
    const dir = m[3] || '';
    const v = SPACING[m[4]];
    if (v) {
      const val = `${neg}${v}`;
      if (!dir) return { decl: `${prop}:${val}` };
      if (dir === 'x') return { decl: `${prop}-left:${val};${prop}-right:${val}` };
      if (dir === 'y') return { decl: `${prop}-top:${val};${prop}-bottom:${val}` };
      const dmap = { t: 'top', b: 'bottom', l: 'left', r: 'right' };
      return { decl: `${prop}-${dmap[dir]}:${val}` };
    }
  }

  // Border radius (rounded, rounded-b-none, rounded-b-2xl, rounded-full, ...)
  if ((m = util.match(/^rounded(?:-(b))?(?:-(.+))?$/))) {
    const side = m[1];
    const key = m[2] || '';
    const v = RADIUS[key];
    if (v) {
      if (side === 'b') return { decl: `border-bottom-left-radius:${v};border-bottom-right-radius:${v}` };
      return { decl: `border-radius:${v}` };
    }
  }

  // Font size & text color
  if ((m = util.match(/^text-(.+)$/))) {
    const tok = m[1];
    if (FONT_SIZE[tok]) {
      const [fs, lh] = FONT_SIZE[tok];
      return { decl: `font-size:${fs};line-height:${lh}` };
    }
    if (/^\[\d+(?:px|rem|em)\]$/.test(tok)) {
      return { decl: `font-size:${tok.slice(1, -1)}` };
    }
    const col = resolveColor(tok);
    if (col) return { decl: `color:${col}` };
  }

  // Background, Border, Accent colors
  if ((m = util.match(/^bg-(.+)$/))) {
    const col = resolveColor(m[1]);
    if (col) return { decl: `background-color:${col}` };
  }
  if ((m = util.match(/^border-(.+)$/))) {
    const col = resolveColor(m[1]);
    if (col) return { decl: `border-color:${col}` };
  }
  if ((m = util.match(/^accent-(.+)$/))) {
    const col = resolveColor(m[1]);
    if (col) return { decl: `accent-color:${col}` };
  }

  return null;
}

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function standaloneClasses(css) {
  const out = new Set();
  for (const m of stripComments(css).matchAll(/([^{}]+)\{/g)) {
    for (const sel of m[1].split(',')) {
      const x = sel.trim().match(/^\.([a-zA-Z_-][\w-]*)(?:::?[a-z-]+(?:\([^)]*\))?)*$/);
      if (x) out.add(x[1]);
    }
  }
  return out;
}

function mentionedClasses(html) {
  const out = new Set();
  const head = html.slice(0, html.search(/<script/i) === -1 ? html.length : html.search(/<script/i));
  for (const st of head.matchAll(/<style(?![^>]*tw-offline-compiled)[^>]*>([\s\S]*?)<\/style>/g)) {
    for (const x of stripComments(st[1]).matchAll(/\.([a-zA-Z_-][\w-]*)/g)) out.add(x[1]);
  }
  return out;
}

export function extractUtilityClasses(html) {
  const withoutCompiled = html.replace(/<style id="tw-offline-compiled">[\s\S]*?<\/style>/, '');
  const styleIdx = withoutCompiled.indexOf('<style>');
  const styleEnd = withoutCompiled.indexOf('</style>');
  const styleBlock = styleIdx >= 0 && styleEnd > styleIdx ? withoutCompiled.slice(styleIdx, styleEnd) : '';
  // صنف «معرّف» = محدد مستقل بالكامل (.card أو .card:hover). ذكره داخل محدد مركّب (.x.hidden) لا يعرّفه.
  const customDefined = standaloneClasses(styleBlock);

  const raw = new Set();
  for (const m of withoutCompiled.matchAll(/\bclass="([^"]*)"/g)) {
    const val = m[1];
    for (const lit of val.matchAll(/'([^']+)'/g)) {
      for (const tok of lit[1].split(/\s+/)) if (tok) raw.add(tok);
    }
    const cleaned = val.replace(/\$\{[^}]*\}/g, ' ');
    for (const tok of cleaned.split(/\s+/)) if (tok) raw.add(tok);
  }
  for (const m of withoutCompiled.matchAll(/classList\.(?:add|remove|toggle)\(([^)]+)\)/g)) {
    for (const lit of m[1].matchAll(/'([^']+)'/g)) {
      for (const tok of lit[1].split(/\s+/)) if (tok) raw.add(tok);
    }
  }
  for (const m of withoutCompiled.matchAll(/className\s*=\s*'([^']+)'/g)) {
    for (const tok of m[1].split(/\s+/)) if (tok) raw.add(tok);
  }
  for (const m of withoutCompiled.matchAll(/(?:cls|c)\s*[:=]\s*[^;\n]*'([^']+)'/g)) {
    for (const lit of m[0].matchAll(/'([^']+)'/g)) {
      for (const tok of lit[1].split(/\s+/)) {
        if (/^(?:text|bg|border)-/.test(tok)) raw.add(tok);
      }
    }
  }

  return [...raw]
    .filter((c) => c && !customDefined.has(c) && !IGNORE_TOKENS.has(c) && !c.startsWith('t-') && /^-?[a-zA-Z0-9_:\[\]\/\.\-\(\)#,%]+$/.test(c))
    .sort();
}

export function compileOfflineTailwind(html) {
  const classes = extractUtilityClasses(html);
  const mentioned = mentionedClasses(html);
  const baseRules = [];
  let hiddenRule = ''; // آخر القواعد الأساسية: يغلب inline-flex وأخواتها كما في Tailwind
  const hoverRules = [];
  const bpRules = { sm: [], md: [], lg: [] };
  const missing = [];
  let componentOnly = 0;

  for (const cls of classes) {
    let bp = null;
    let isHover = false;
    let core = cls;

    const parts = cls.split(':');
    if (parts.length === 2) {
      if (BREAKPOINTS[parts[0]]) { bp = parts[0]; core = parts[1]; }
      else if (parts[0] === 'hover') { isHover = true; core = parts[1]; }
    }

    const res = compileSingleUtility(core);
    if (!res) {
      // صنف مخصص يظهر فقط ضمن محددات مركّبة (مثل open) ليس أداة Tailwind ناقصة
      if (!mentioned.has(cls)) missing.push(cls);
      else componentOnly += 1;
      continue;
    }
    const sel = `.${cssEscape(cls)}${isHover ? ':hover' : ''}${res.childSuffix || ''}`;
    const rule = `${sel}{${res.decl}}`;
    if (bp) bpRules[bp].push(rule);
    else if (isHover) hoverRules.push(rule);
    else if (cls === 'hidden') hiddenRule = rule;
    else baseRules.push(rule);
  }

  const preflight = [
    '*,::before,::after{box-sizing:border-box;border-width:0;border-style:solid;border-color:var(--border,currentColor)}',
    'h1,h2,h3,h4,h5,h6{font-size:inherit;font-weight:inherit;margin:0}',
    'p,figure,blockquote,dl,dd{margin:0}',
    'button,input,optgroup,select,textarea{font-family:inherit;font-size:100%;line-height:inherit;color:inherit;margin:0;padding:0}',
    'button,[role="button"]{cursor:pointer;background-color:transparent;background-image:none}',
    'img,svg,video,canvas{display:block;max-width:100%}',
    'ol,ul,menu{list-style:none;margin:0;padding:0}',
    'a{color:inherit;text-decoration:inherit}',
  ].join('');

  const parts = [preflight, baseRules.join('') + hiddenRule];
  if (hoverRules.length) {
    parts.push(`@media (hover:hover) and (pointer:fine){${hoverRules.join('')}}`);
  }
  for (const [k, minW] of Object.entries(BREAKPOINTS)) {
    if (bpRules[k].length) {
      parts.push(`@media (min-width:${minW}){${bpRules[k].join('')}}`);
    }
  }

  return {
    css: parts.join(''),
    compiledCount: classes.length - missing.length - componentOnly,
    totalCount: classes.length - componentOnly,
    missing,
  };
}
