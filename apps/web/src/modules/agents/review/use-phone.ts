import { useMediaQuery } from '@/shell';

const PHONE_QUERY = '(max-width: 639px)';

export const usePhone = () => useMediaQuery(PHONE_QUERY);
