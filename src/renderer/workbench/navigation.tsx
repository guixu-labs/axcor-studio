import type { ReactNode } from 'react';
import type { Messages } from '../i18n';

type LabelKey = { [Key in keyof Messages]: Messages[Key] extends string ? Key : never }[keyof Messages];

type NavigationItem = {
  id: string;
  label: LabelKey;
  icon: ReactNode;
  placement?: 'bottom';
} & ({ kind: 'sidebar'; title: LabelKey; layout?: 'fill' } | { kind: 'content' | 'dialog' });

export const navigationSchema = [
  {
    id: 'workbench',
    kind: 'sidebar',
    label: 'workbench',
    title: 'workspace',
    layout: 'fill',
    icon: <span className="workspace-glyph">&#xeaf0;</span>,
  },
  {
    id: 'versions',
    kind: 'sidebar',
    label: 'versions',
    title: 'versions',
    layout: 'fill',
    icon: <span className="workspace-glyph">&#xea68;</span>,
  },
  { id: 'runs', kind: 'sidebar', label: 'runs', title: 'runs', icon: '▶' },
  {
    id: 'experiments',
    kind: 'sidebar',
    label: 'experiments',
    title: 'experiments',
    icon: <span className="workspace-glyph">&#xea79;</span>,
  },
  {
    id: 'insight',
    kind: 'content',
    label: 'insight',
    icon: (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect x="3" y="4" width="18" height="16" rx="3" />
        <path d="M6.5 12h2.75l2-4 2.5 8 2-4h1.75" />
      </svg>
    ),
  },
  { id: 'settings', kind: 'dialog', label: 'settings', icon: '⚙', placement: 'bottom' },
] as const satisfies readonly NavigationItem[];

export type NavigationEntry = (typeof navigationSchema)[number];
export type NavigationId = NavigationEntry['id'];
export type SidebarId = Extract<NavigationEntry, { kind: 'sidebar' }>['id'];
export type NavigationMessages = Pick<Messages, NavigationEntry['label']>;

export type SidebarViews = Record<SidebarId, { body: ReactNode; actions?: ReactNode }>;
