import {
  BookOpen,
  Bug,
  Calendar,
  ChartColumn,
  Code,
  Database,
  FileText,
  FlaskConical,
  GitBranch,
  Layers,
  Lock,
  MessageSquare,
  Rocket,
  Search,
  ShieldCheck,
  Siren,
  Terminal,
  Users,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { itemFormMessages } from './item-form.messages';

export const ITEM_ICON_KEYS = [
  'code',
  'terminal',
  'database',
  'git-branch',
  'bug',
  'flask',
  'shield',
  'lock',
  'search',
  'file-text',
  'book',
  'message',
  'calendar',
  'chart',
  'rocket',
  'siren',
  'users',
  'layers',
  'wrench',
] as const;

export type ItemIconKey = (typeof ITEM_ICON_KEYS)[number];

const GLYPHS: Record<ItemIconKey, LucideIcon> = {
  code: Code,
  terminal: Terminal,
  database: Database,
  'git-branch': GitBranch,
  bug: Bug,
  flask: FlaskConical,
  shield: ShieldCheck,
  lock: Lock,
  search: Search,
  'file-text': FileText,
  book: BookOpen,
  message: MessageSquare,
  calendar: Calendar,
  chart: ChartColumn,
  rocket: Rocket,
  siren: Siren,
  users: Users,
  layers: Layers,
  wrench: Wrench,
};

export function isItemIconKey(icon: string | null | undefined): icon is ItemIconKey {
  return !!icon && (ITEM_ICON_KEYS as readonly string[]).includes(icon);
}

export function itemIconGlyph(icon: string | null | undefined): LucideIcon | null {
  return isItemIconKey(icon) ? GLYPHS[icon] : null;
}

export function itemIconLabel(key: ItemIconKey): string {
  return itemFormMessages.t(`icon.${key}`);
}
