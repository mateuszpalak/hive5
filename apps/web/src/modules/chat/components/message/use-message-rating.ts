import { useState } from 'react';
import type { ChatMessage } from '../../types';
import { isRateableAgentReply, useMyRating, useRateAgentReply } from '../AgentFeedback';

export function useMessageRating(m: ChatMessage, preview: boolean) {
  const rateable = !preview && isRateableAgentReply(m);
  const rating = useMyRating(m.channelId, m.id, rateable);
  const rate = useRateAgentReply(m);
  const [improve, setImprove] = useState(false);
  const rateUp = () => {
    setImprove(false);
    rate.mutate({ rating: rating === 'up' ? null : 'up' });
  };
  const rateDown = () => {
    if (rating === 'down' && !improve) {
      rate.mutate({ rating: null });
      return;
    }
    if (rating !== 'down') rate.mutate({ rating: 'down' });
    setImprove(true);
  };
  return { rateable, rating, improve, setImprove, rateUp, rateDown };
}

export type MessageRating = ReturnType<typeof useMessageRating>;
