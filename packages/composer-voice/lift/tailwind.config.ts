// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import type { Config } from 'tailwindcss';
import defaultTheme from 'tailwindcss/defaultTheme';

// Doctrine 11 / ADR-0014: this file binds Tailwind's presentation vocabulary
// to semantic roles. Values remain owned by the generated theme + selected
// presentation version; utility classes never become a second value authority.
const token = (name: string) => `rgb(var(--${name}-rgb) / <alpha-value>)`;
const role = (name: string) => `var(--${name})`;

const namedSpacing = {
  '1': role('space-1'),
  '2': role('space-2'),
  '3': role('space-3'),
  '4': role('space-4'),
  '5': role('space-5'),
  '6': role('space-6'),
  '8': role('space-8'),
  '10': role('space-10'),
  '12': role('space-12'),
} satisfies Record<string, string>;

const semanticSpacing = Object.freeze(Object.fromEntries(
  Object.keys(defaultTheme.spacing).map((key) => {
    const named = namedSpacing[key as keyof typeof namedSpacing];
    if (named) return [key, named];
    const numeric = Number(key);
    if (Number.isFinite(numeric) && numeric > 0) {
      return [key, `calc(${role('space-1')} * ${numeric})`];
    }
    return [key, defaultTheme.spacing[key as keyof typeof defaultTheme.spacing]];
  }),
));

const config: Config = {
  content: ['./src/**/*.{ts,tsx,mdx}'],
  theme: {
    spacing: semanticSpacing,
    fontFamily: {
      ...defaultTheme.fontFamily,
      sans: [role('font-sans')],
      mono: [role('font-mono')],
      display: [role('font-display')],
      body: [role('font-sans')],
    },
    fontSize: {
      xs: role('font-size-xs'),
      sm: role('font-size-sm'),
      base: role('font-size-base'),
      lg: role('font-size-lg'),
      xl: role('font-size-xl'),
      '2xl': role('font-size-2xl'),
      '3xl': role('font-size-3xl'),
      '4xl': role('font-size-4xl'),
      '5xl': role('font-size-5xl'),
      '6xl': role('font-size-6xl'),
      '7xl': role('font-size-7xl'),
      '8xl': role('font-size-8xl'),
      '9xl': role('font-size-9xl'),
      label: role('tracked-font-size'),
      'heading-sm': role('heading-small-size'),
      'heading-md': role('heading-medium-size'),
      'heading-lg': role('heading-large-size'),
      'body-sm': role('body-small-size'),
      'body-md': role('body-medium-size'),
      'body-lg': role('body-large-size'),
      'body-xl': role('body-xl-size'),
      'mono-badge': role('mono-badge-size'),
      'mono-sm': role('mono-small-size'),
      'mono-md': role('mono-medium-size'),
      'mono-lg': role('mono-large-size'),
      statement: role('statement-font-size'),
    },
    fontWeight: {
      thin: role('font-weight-thin'),
      extralight: role('font-weight-extralight'),
      light: role('font-weight-light'),
      normal: role('font-weight-normal'),
      medium: role('font-weight-medium'),
      semibold: role('font-weight-semibold'),
      bold: role('font-weight-bold'),
      extrabold: role('font-weight-extrabold'),
      black: role('font-weight-black'),
    },
    lineHeight: {
      ...defaultTheme.lineHeight,
      none: role('line-height-none'),
      tight: role('line-height-tight'),
      snug: role('line-height-snug'),
      normal: role('line-height-normal'),
      relaxed: role('line-height-relaxed'),
      loose: role('line-height-loose'),
      '3': role('space-3'),
      '4': role('space-4'),
      '5': role('space-5'),
      '6': role('space-6'),
      '7': `calc(${role('space-6')} + ${role('space-1')})`,
      '8': role('space-8'),
      '9': `calc(${role('space-8')} + ${role('space-1')})`,
      '10': role('space-10'),
    },
    letterSpacing: {
      tighter: role('letter-spacing-tighter'),
      tight: role('letter-spacing-tight'),
      normal: role('letter-spacing-normal'),
      wide: role('letter-spacing-wide'),
      wider: role('letter-spacing-wider'),
      widest: role('letter-spacing-widest'),
      label: role('letter-spacing-label'),
    },
    borderRadius: {
      none: '0px',
      DEFAULT: role('radius-md'),
      sm: role('radius-sm'),
      md: role('radius-md'),
      lg: role('radius-lg'),
      xl: role('radius-xl'),
      '2xl': role('radius-2xl'),
      '3xl': role('radius-3xl'),
      full: role('radius-full'),
    },
    boxShadow: {
      none: 'none',
      control: role('shadow-control'),
      raised: role('shadow-raised'),
      overlay: role('shadow-overlay'),
      media: role('shadow-media'),
    },
    opacity: {
      '0': role('opacity-hidden'),
      '30': role('opacity-unavailable'),
      '40': role('opacity-disabled'),
      '45': role('opacity-dimmed'),
      '50': role('opacity-muted'),
      '60': role('opacity-subdued'),
      '70': role('opacity-secondary'),
      '90': role('opacity-hover'),
      '100': role('opacity-visible'),
    },
    animation: {
      none: 'none',
      pulse: `${role('duration-pulse')} ${role('ease-pulse')} infinite`,
    },
    keyframes: {
      pulse: {
        '50%': { opacity: role('opacity-pulse') },
      },
    },
    transitionDuration: {
      DEFAULT: role('duration-normal'),
      '0': '0ms',
      '75': role('duration-fast'),
      '100': role('duration-fast'),
      '150': role('duration-snappy'),
      '200': role('duration-normal'),
      '300': role('duration-moderate'),
      '500': role('duration-slow'),
      '700': role('duration-slow'),
      '1000': role('duration-slow'),
    },
    transitionTimingFunction: {
      DEFAULT: role('ease-default'),
      linear: role('ease-linear'),
      in: role('ease-in'),
      out: role('ease-out'),
      'in-out': role('ease-in-out'),
    },
    maxWidth: {
      ...defaultTheme.maxWidth,
      reading: role('composition-reading'),
    },
    extend: {
      colors: {
        action: {
          primary: token('action-primary'),
          foreground: token('action-primary-foreground'),
          hover: token('action-primary-hover'),
        },
        avatar: {
          surface: token('avatar-surface'),
          foreground: token('avatar-foreground'),
          border: token('avatar-border'),
        },
        // Legacy OST names → semantic roles (bind by meaning — ROSETTA-MAP §1).
        // Retire per call site onto the semantic names, then delete the alias.
        ost: {
          sand: token('accent'),
          straw: token('accent'),
          coal: token('brand-ink'),
          apple: token('status-error'),
          fog: token('surface-muted'),
        },
      },
      borderRadius: {
        pill: role('radius-full'),
      },
    },
  },
  plugins: [],
};

export default config;
