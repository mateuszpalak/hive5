import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { defineWebModule, type ChannelSlotProps } from '@/shell';
import { ChannelCanvasButton, ChannelCanvasDock } from './ChannelCanvasDock';
import { CanvasRealtime } from './Realtime';

function CanvasHeaderButton({ channelId }: ChannelSlotProps) {
  return <ChannelCanvasButton channelId={channelId} />;
}

function CanvasPanel({ channelId, channelName }: ChannelSlotProps) {
  return <ChannelCanvasDock channelId={channelId} channelName={channelName} />;
}

export default defineWebModule({
  id: 'canvas',
  routes: (parent) => [createRoute({ getParentRoute: () => parent, path: '/canvas/$channelId', component: lazyRouteComponent(() => import('./ChannelCanvasDock'), 'CanvasPage') })],
  slots: {
    'channel.header': [{ id: 'canvas.button', order: 20, component: CanvasHeaderButton }],
    'channel.panel': [{ id: 'canvas.dock', order: 10, component: CanvasPanel }],
  },
  Background: CanvasRealtime,
});
