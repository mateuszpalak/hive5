import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { defineWebModule, type ChannelSlotProps } from '@/shell';
import { ChannelCanvasDock, useChannelDocument } from './ChannelCanvasDock';
import { CanvasRealtime } from './Realtime';

function CanvasPanel({ channelId, channelName }: ChannelSlotProps) {
  return <ChannelCanvasDock channelId={channelId} channelName={channelName} />;
}

export default defineWebModule({
  id: 'canvas',
  routes: (parent) => [createRoute({ getParentRoute: () => parent, path: '/canvas/$channelId', component: lazyRouteComponent(() => import('./ChannelCanvasDock'), 'CanvasPage') })],
  provides: { useChannelDocument },
  slots: {
    'channel.panel': [{ id: 'canvas.dock', order: 10, component: CanvasPanel }],
  },
  Background: CanvasRealtime,
});
