import { defineWebModule } from '@/shell';

/**
 * Channel document — canvas (PLAN §15.1 p.11). Skeleton from the v3 groundwork: auto-discovered by
 * the module registry; the canvas workstream adds routes / panels here. Gate the UI with
 * `useFeature('channel-canvas')` (preview feature).
 */
export default defineWebModule({
  id: 'canvas',
});
