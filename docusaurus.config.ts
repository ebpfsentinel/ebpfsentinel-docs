import {themes as prismThemes} from 'prism-react-renderer';
import type {Config} from '@docusaurus/types';
import type * as Preset from '@docusaurus/preset-classic';
import {existsSync, readFileSync} from 'node:fs';

// The releases with their own documentation, newest first, each a snapshot of
// `docs/` cut by `npm run version:cut` when its manifest turned stable and held
// to the release manifests by `check:doc-versions`. The newest is served at the
// root, so a reader who installed the current release reads what it does; the
// main branch is served under `/next/`. Before the first stable release there
// is no snapshot and the root serves the main branch.
const versionsFile = new URL('./versions.json', import.meta.url);
const releases: string[] = existsSync(versionsFile)
  ? JSON.parse(readFileSync(versionsFile, 'utf8'))
  : [];

const config: Config = {
  title: 'eBPFsentinel',
  // The product definition, the same sentence the website holds in core/positioning and the
  // agent's README opens with (the website's check:definition compares them).
  tagline:
    'eBPFsentinel is an open source Linux agent: firewall, NAT, load balancing, DDoS mitigation, IDS/IPS and DLP, built on eBPF programs in the kernel.',
  favicon: 'img/ebpfsentinel-mark-violet.svg',

  // Published by the `deploy` job of `.github/workflows/ci.yml`.
  url: 'https://docs.ebpfsentinel.io',
  baseUrl: '/',

  organizationName: 'ebpfsentinel',
  projectName: 'ebpfsentinel-docs',

  onBrokenLinks: 'throw',
  onBrokenAnchors: 'throw',

  i18n: {
    defaultLocale: 'en',
    locales: ['en'],
  },

  markdown: {
    // Treat .md as CommonMark (no MDX) so existing files with <, {, etc. don't break.
    format: 'md',
    hooks: {
      onBrokenMarkdownLinks: 'throw',
    },
  },

  presets: [
    [
      'classic',
      {
        docs: {
          path: 'docs',
          routeBasePath: '/',
          sidebarPath: './sidebars.ts',
          // editUrl: 'https://github.com/ebpfsentinel/ebpfsentinel-docs/edit/main/',
          versions:
            releases.length > 0
              ? {current: {label: 'Next (unreleased)', path: 'next', banner: 'unreleased'}}
              : {current: {label: 'Unreleased'}},
        },
        blog: false,
        theme: {
          customCss: './src/css/custom.css',
        },
      } satisfies Preset.Options,
    ],
  ],

  plugins: [
    [
      '@easyops-cn/docusaurus-search-local',
      {
        hashed: true,
        indexDocs: true,
        indexBlog: false,
        docsRouteBasePath: '/',
        highlightSearchTermsOnTargetPage: true,
      },
    ],
  ],

  themeConfig: {
    image: 'img/ebpfsentinel-mark-violet.svg',
    colorMode: {
      defaultMode: 'dark',
      respectPrefersColorScheme: true,
    },
    navbar: {
      title: '',
      logo: {
        alt: 'eBPFsentinel',
        src: 'img/ebpfsentinel-lockup-light.svg',
        srcDark: 'img/ebpfsentinel-lockup-dark.svg',
      },
      items: [
        {type: 'docSidebar', sidebarId: 'docs', position: 'left', label: 'Docs'},
        ...(releases.length > 0
          ? [{type: 'docsVersionDropdown' as const, position: 'right' as const}]
          : []),
        {
          href: 'https://github.com/ebpfsentinel',
          label: 'GitHub',
          position: 'right',
        },
      ],
    },
    footer: {
      style: 'dark',
      links: [
        {
          title: 'Docs',
          items: [
            {label: 'Getting Started', to: '/getting-started/quickstart'},
            {label: 'Features', to: '/features/overview'},
            {label: 'Configuration', to: '/configuration/overview'},
          ],
        },
        {
          title: 'Reference',
          items: [
            {label: 'REST API', to: '/api-reference/rest-api'},
            {label: 'CLI', to: '/cli-reference/'},
            {label: 'FAQ', to: '/faq'},
          ],
        },
      ],
      copyright: `Documentation under CC BY 4.0 · eBPFsentinel agent AGPL-3.0 · Enterprise edition proprietary.`,
    },
    prism: {
      theme: prismThemes.github,
      darkTheme: prismThemes.dracula,
      additionalLanguages: ['rust', 'toml', 'bash', 'yaml', 'json', 'protobuf', 'docker', 'nginx'],
    },
  } satisfies Preset.ThemeConfig,
};

export default config;
