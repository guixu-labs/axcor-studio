import type { ReactNode } from 'react';
import type { Messages } from '../i18n';
import { ChartLine, FileText, Flask, Gear, GitBranch, SlidersHorizontal } from '@phosphor-icons/react';

type LabelKey = { [Key in keyof Messages]: Messages[Key] extends string ? Key : never }[keyof Messages];

type NavigationItem = {
  id: string;
  label: LabelKey;
  icon: ReactNode;
  placement?: 'bottom';
} & ({ kind: 'sidebar'; title: LabelKey; layout?: 'fill' } | { kind: 'content' | 'dialog' });

export const navigationSchema = [
  { id: 'workbench', kind: 'sidebar', label: 'workbench', title: 'workspace', layout: 'fill', icon: <FileText /> },
  { id: 'versions', kind: 'sidebar', label: 'versions', title: 'versions', layout: 'fill', icon: <GitBranch /> },
  { id: 'runs', kind: 'sidebar', label: 'runConfig', title: 'runs', icon: <SlidersHorizontal /> },
  { id: 'experiments', kind: 'content', label: 'experiments', icon: <Flask /> },
  { id: 'insight', kind: 'content', label: 'insight', icon: <ChartLine /> },
  { id: 'settings', kind: 'dialog', label: 'settings', icon: <Gear />, placement: 'bottom' },
] as const satisfies readonly NavigationItem[];

export type NavigationEntry = (typeof navigationSchema)[number];
export type NavigationId = NavigationEntry['id'];
export type SidebarId = Extract<NavigationEntry, { kind: 'sidebar' }>['id'];
export type SidebarViews = Record<Exclude<SidebarId, 'runs'>, { body: ReactNode; actions?: ReactNode }>;
